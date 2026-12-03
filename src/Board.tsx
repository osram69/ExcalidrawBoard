import { CaptureUpdateAction, convertToExcalidrawElements, Excalidraw, MainMenu, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { chunkBySize, exportFileName, exportJSON, prepareImport } from "./archive";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TimerState } from "../server/timer.ts";
import type { BoardSession } from "./session";
import type { MyVotes, VotePublic } from "../server/votes.ts";
import { shouldReturnToLogin } from "./expiry";
import { closedAula } from "./goto";
import { Invite } from "./Invite";
import { Rooms } from "./Rooms";
import type { PresenceInfo } from "./roomsLogic";
import { registerLibrary } from "./library";
import { instantiate, TEMPLATES, type Template } from "./templates";
import { TimerPill } from "./Timer";
import { VoteLayer, VotePanel, type NoteBox, type ViewInfo } from "./Votes";

type Status = "connecting" | "online" | "offline";
interface Peer { id: string; name: string; color: string; role: string }

const light = (hex: string) => hex + "33";

// colori delle note adesive
const NOTE_COLORS = [
  { name: "Giallo", bg: "#ffec99" },
  { name: "Rosa", bg: "#ffc9c9" },
  { name: "Verde", bg: "#b2f2bb" },
  { name: "Azzurro", bg: "#a5d8ff" },
  { name: "Arancio", bg: "#ffd8a8" },
];

interface BoardProps {
  session: BoardSession;
  onExpired: () => void; // il server ha chiuso il collegamento perché l'accesso è scaduto (codice 4001)
  onLogout?: () => void; // "Esci": solo per chi è entrato con il login
  onGoto: (room: string, token: string) => void; // il server ci sposta in un'altra board (stanza o aula)
  onBackToAula: (aula: string) => void; // la stanza è chiusa: si torna all'aula
}

/** Votazione con i puntini: disattivata per ora (pannello, puntini sulle note e comandi). Per riattivarla basta mettere `true`. */
const VOTING_ENABLED = false;

export function Board({ session, onExpired, onLogout, onGoto, onBackToAula }: BoardProps) {
  const apiRef = useRef<any>(null);
  const [api, setApi] = useState<any>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [timer, setTimer] = useState<{ state: TimerState; offsetMs: number }>({ state: { status: "idle", endsAt: 0, remainingMs: 0, durationMs: 0 }, offsetMs: 0 });
  const [votes, setVotes] = useState<VotePublic>({ open: false, perPerson: 5, totals: {} });
  const [myVotes, setMyVotes] = useState<MyVotes>({ mine: {}, left: 0 });
  const [voteView, setVoteView] = useState<{ view: ViewInfo; notes: NoteBox[] }>({ view: { scrollX: 0, scrollY: 0, zoom: 1 }, notes: [] });
  const [budgetDraft, setBudgetDraft] = useState(5);
  const [menu, setMenu] = useState(false); // sul telefono Stanze, Invita, Esci e le etichette stanno dietro il pulsante a tre righe
  const [tplOpen, setTplOpen] = useState(false);
  const [presence, setPresence] = useState<PresenceInfo | null>(null); // chi è collegato nel corso (solo per il trainer)
  const [where, setWhere] = useState<{ aula: string; round: number | null; n: number | null } | null>(null);
  const [roomsErr, setRoomsErr] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "stanze" | "invita">(null);
  const viewRaf = useRef<number | null>(null);
  const viewKey = useRef("");
  const votesActive = VOTING_ENABLED && (votes.open || Object.keys(votes.totals).length > 0);
  const votesActiveRef = useRef(false);
  votesActiveRef.current = votesActive;
  const wsRef = useRef<WebSocket | null>(null);
  const sentVersion = useRef(new Map<string, string>()); // id -> "versione:nonce" già noto al server
  const sentFiles = useRef(new Set<string>());
  const peers = useRef(new Map<string, Peer & { pointer?: any; button?: string; sel?: string[] }>());
  const flushTimer = useRef<number | null>(null);
  const firstInit = useRef(true);
  const readonly = session.role === "viewer";
  const participant = session.role === "participant"; // modifica solo i propri oggetti (lo impone il server; qui si evita solo di selezionare quelli altrui)
  const myKey = useRef("");
  const foreign = (e: any) => !!e.customData?.owner && e.customData.owner !== myKey.current;

  const setApiBoth = useCallback((a: any) => {
    apiRef.current = a;
    setApi(a);
  }, []);

  const pushCollaborators = useCallback(() => {
    const a = apiRef.current;
    if (!a) return;
    const m = new Map<string, any>();
    for (const [id, p] of peers.current) {
      m.set(id, {
        pointer: p.pointer,
        button: p.button,
        selectedElementIds: Object.fromEntries((p.sel || []).map((s) => [s, true])),
        username: p.name,
        color: { background: light(p.color), stroke: p.color },
        id,
      });
    }
    a.updateScene({ collaborators: m });
  }, []);

  const send = (msg: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  /** Manda al server gli elementi cambiati da quando glieli abbiamo mandati l'ultima volta. */
  const flush = useCallback(() => {
    flushTimer.current = null;
    const a = apiRef.current;
    if (!a || readonly) return;
    const changed = a.getSceneElementsIncludingDeleted().filter((e: any) => sentVersion.current.get(e.id) !== `${e.version}:${e.versionNonce}`);
    if (changed.length) {
      for (const e of changed) sentVersion.current.set(e.id, `${e.version}:${e.versionNonce}`);
      // a blocchi: un messaggio solo ha limiti di peso e di numero (un import grande li supererebbe)
      for (const part of chunkBySize(changed, 3_000_000, 400)) send({ t: "els", els: part });
    }
    const files = Object.values(a.getFiles() as Record<string, any>).filter((f: any) => !sentFiles.current.has(f.id));
    if (files.length) {
      for (const f of files as any[]) sentFiles.current.add(f.id);
      for (const part of chunkBySize(files, 8_000_000, 20)) send({ t: "files", files: part });
    }
  }, [readonly]);

  const applyRemote = useCallback((els: any[]) => {
    const a = apiRef.current;
    if (!a) return;
    for (const e of els) sentVersion.current.set(e.id, `${e.version}:${e.versionNonce}`);
    els = restoreElements(els as any, null) as any[]; // ripara campi mancanti: un elemento difettoso non deve bloccare la lavagna
    const merged = reconcileElements(a.getSceneElementsIncludingDeleted(), els as any, a.getAppState());
    a.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
  }, []);

  /** Posizione e zoom della vista e note visibili, per i badge dei voti: al massimo una volta per frame, solo se cambia qualcosa. */
  const scheduleVoteView = useCallback(() => {
    if (viewRaf.current !== null) return;
    viewRaf.current = requestAnimationFrame(() => {
      viewRaf.current = null;
      const a = apiRef.current;
      if (!a || !votesActiveRef.current) return;
      const s = a.getAppState();
      const notes: NoteBox[] = a
        .getSceneElements()
        .filter((e: any) => !e.isDeleted && e.customData?.kind === "nota")
        .map((e: any) => ({ id: e.id, x: e.x, y: e.y, width: e.width, height: e.height }));
      const next = { view: { scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value }, notes };
      const key = JSON.stringify(next);
      if (key === viewKey.current) return;
      viewKey.current = key;
      setVoteView(next);
    });
  }, []);
  useEffect(() => {
    if (votesActive) scheduleVoteView();
  }, [votesActive, scheduleVoteView]);

  /** Centro della parte di lavagna visibile, in coordinate della scena. */
  const viewCenter = () => {
    const s = apiRef.current.getAppState();
    return { x: s.width / 2 / s.zoom.value - s.scrollX, y: s.height / 2 / s.zoom.value - s.scrollY };
  };

  /** Aggiunge elementi alla scena (e li seleziona); la sincronizzazione parte dall'onChange di Excalidraw. */
  const insert = (skeleton: any[], selectIndex = 0) => {
    const a = apiRef.current;
    const created = convertToExcalidrawElements(skeleton as any);
    // piccolo scarto a cascata, così più note inserite di fila non si sovrappongono esattamente
    const n = a.getSceneElements().length % 6;
    for (const e of created as any[]) {
      e.x += n * 14;
      e.y += n * 14;
    }
    a.updateScene({
      elements: [...a.getSceneElementsIncludingDeleted(), ...created],
      appState: { selectedElementIds: { [(created as any[])[selectIndex].id]: true } },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const addNote = (bg: string) => {
    const { x, y } = viewCenter();
    insert([
      {
        type: "rectangle",
        x: x - 100,
        y: y - 100,
        width: 200,
        height: 200,
        backgroundColor: bg,
        fillStyle: "solid",
        strokeColor: "transparent",
        roughness: 0,
        roundness: { type: 3 },
        customData: { kind: "nota", author: session.name },
        label: { text: "Scrivi qui…", fontSize: 20, strokeColor: "#1e1e1e", textAlign: "center", verticalAlign: "middle" },
      },
    ]);
  };

  /** Blocca gli oggetti selezionati (e il testo al loro interno): non si selezionano né si spostano più, così non intercettano i clic sugli oggetti sotto. Si sbloccano dal menu del foglio ("Sblocca tutto") o col tasto destro. */
  const lockSelected = () => {
    const a = apiRef.current;
    if (!a) return;
    const sel = a.getAppState().selectedElementIds as Record<string, boolean>;
    const all = a.getSceneElementsIncludingDeleted() as any[];
    const ids = new Set(Object.keys(sel).filter((id) => sel[id]));
    for (const e of all) if (ids.has(e.id)) for (const b of e.boundElements ?? []) if (b.type === "text") ids.add(b.id);
    if (!ids.size) return void window.alert("Seleziona prima gli oggetti da bloccare (per esempio un grafo incollato).");
    const now = Date.now();
    a.updateScene({
      elements: all.map((e) => (ids.has(e.id) && !e.locked ? { ...e, locked: true, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: now } : e)),
      appState: { selectedElementIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  /** Scarica la board com'è adesso in un file .excalidraw (oggetti e immagini; non voti, timer e stanze). */
  const saveBoard = () => {
    const a = apiRef.current;
    if (!a) return;
    const blob = new Blob([exportJSON(a.getSceneElements(), a.getFiles())], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFileName(session.room);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  /** Aggiunge al foglio il contenuto di un file .excalidraw (di questa board o di un'altra): non cancella niente, tutto va al centro della vista. */
  const importBoard = async (file: File | undefined) => {
    const a = apiRef.current;
    if (!file || !a) return;
    const r = prepareImport(await file.text(), viewCenter());
    if ("error" in r) return void window.alert(`Non riesco a importare "${file.name}": ${r.error}`);
    if (!r.elements.length) return void window.alert("Il file non contiene oggetti da importare.");
    const sc = r.scartati;
    const skipped = sc.tipo + sc.immagini + sc.imageMissing;
    const note = skipped ? `

Non verranno importati ${skipped} elementi non supportati (contenuti incorporati, SVG o immagini oltre 10 MB).` : "";
    if (!window.confirm(`Aggiungere a questa board ${r.elements.length} oggetti${r.files.length ? ` e ${r.files.length} immagini` : ""} da "${file.name}"? Li vedranno subito tutti.${note}`)) return;
    a.addFiles(r.files);
    const restored = restoreElements(r.elements as any, null) as any[];
    a.updateScene({
      elements: [...a.getSceneElementsIncludingDeleted(), ...restored],
      appState: { selectedElementIds: Object.fromEntries(restored.map((e) => [e.id, true])) },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  /** Inserisce un template al centro della vista (in un frame col suo nome). */
  const addTemplate = (t: Template) => {
    const { x, y } = viewCenter();
    insert(instantiate(t).map((e) => ({ ...e, x: e.x + x, y: e.y + y })));
    setTplOpen(false);
  };

  const addFrame = () => {
    const { x, y } = viewCenter();
    const count = apiRef.current.getSceneElements().filter((e: any) => e.type === "frame").length + 1;
    insert([{ type: "frame", children: [], name: `Frame ${count}`, x: x - 480, y: y - 270, width: 960, height: 540 }]);
  };

  /** Aggiunge foto dal dispositivo (o dalla fotocamera, su telefono): ridotte a 1600 px per stare nel limite del server. */
  const addPhotos = async (list: FileList | null) => {
    const a = apiRef.current;
    if (!list || !a) return;
    for (const file of Array.from(list).slice(0, 6)) {
      try {
        const bmp = await createImageBitmap(file);
        const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const w = Math.round(bmp.width * k);
        const h = Math.round(bmp.height * k);
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        cv.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
        let mimeType = file.type === "image/png" ? "image/png" : "image/jpeg"; // PNG resta tale (trasparenze, schermate); il resto diventa JPEG
        let dataURL = cv.toDataURL(mimeType, 0.85);
        if (dataURL.length > 9_000_000 && mimeType === "image/png") {
          mimeType = "image/jpeg";
          dataURL = cv.toDataURL(mimeType, 0.85);
        }
        const id = crypto.randomUUID().replace(/-/g, "");
        a.addFiles([{ id, mimeType, dataURL, created: Date.now() }]);
        const show = Math.min(1, 480 / Math.max(w, h)); // sulla lavagna parte a ~480 px: si ridimensiona a mano
        const { x, y } = viewCenter();
        insert([{ type: "image", fileId: id, status: "saved", x: x - (w * show) / 2, y: y - (h * show) / 2, width: w * show, height: h * show, customData: { kind: "foto", author: session.name } }]);
      } catch (e) {
        console.error("Foto non inserita:", e);
        window.alert(`Non riesco ad aggiungere "${file.name}": formato non supportato o file danneggiato.`);
      }
    }
  };

  // libreria di forme per l'architettura (solo chi può disegnare); gli errori restano in console
  useEffect(() => {
    if (!api || readonly) return;
    registerLibrary(api, (sk) => convertToExcalidrawElements(sk as any) as any[]).catch((e) => console.error("Libreria di forme non caricata:", e));
  }, [api, readonly]);

  // connessione, con riconnessione automatica
  useEffect(() => {
    if (!api) return;
    let stop = false;
    let retry = 0;
    let timer: number | undefined;
    const open = () => {
      setStatus("connecting");
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/connect/${session.room}?t=${encodeURIComponent(session.token)}`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setStatus("online");
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.t === "init") {
          myKey.current = m.me.key;
          peers.current.clear();
          for (const p of m.peers as Peer[]) peers.current.set(p.id, p);
          applyRemote(m.els);
          if (firstInit.current) {
            firstInit.current = false;
            if (m.els.length) apiRef.current.scrollToContent(undefined, { fitToContent: true });
          }
          pushCollaborators();
          if (m.timer) setTimer({ state: m.timer.state, offsetMs: m.timer.now - Date.now() });
          if (m.votes) setVotes(m.votes);
          if (m.myVotes) setMyVotes(m.myVotes);
          if (m.course) setWhere(m.course);
          if (!readonly) flush(); // dopo una riconnessione rimanda ciò che si è disegnato offline
        } else if (m.t === "timer") setTimer({ state: m.state, offsetMs: m.now - Date.now() });
        else if (m.t === "votes") {
          setVotes({ open: m.open, perPerson: m.perPerson, totals: m.totals });
          if (m.open) setBudgetDraft(m.perPerson);
        } else if (m.t === "my-votes") setMyVotes({ mine: m.mine, left: m.left });
        else if (m.t === "presence") setPresence({ rooms: m.rooms, current: m.current, history: m.history });
        else if (m.t === "goto") {
          // prima si manda quello che è ancora in attesa (ultime modifiche, immagini), poi si cambia pagina
          flush();
          window.setTimeout(() => onGoto(m.room, m.token), 200);
        }
        else if (m.t === "rooms-error") setRoomsErr(m.motivo);
        else if (m.t === "els") applyRemote(m.els);
        else if (m.t === "deny") {
          // il server ha respinto una modifica a oggetti altrui: si ripristina la loro versione
          const back = new Map<string, any>((restoreElements(m.els, null) as any[]).map((e: any) => [e.id, e]));
          for (const e of m.els) sentVersion.current.set(e.id, `${e.version}:${e.versionNonce}`);
          const a = apiRef.current;
          a.updateScene({ elements: a.getSceneElementsIncludingDeleted().map((e: any) => back.get(e.id) ?? e), captureUpdate: CaptureUpdateAction.NEVER });
        }
        else if (m.t === "files") {
          for (const f of m.files) sentFiles.current.add(f.id);
          apiRef.current.addFiles(m.files);
        } else if (m.t === "join") {
          peers.current.set(m.peer.id, m.peer);
          pushCollaborators();
        } else if (m.t === "leave") {
          peers.current.delete(m.id);
          pushCollaborators();
        } else if (m.t === "ptr") {
          const p = peers.current.get(m.id);
          if (p) {
            p.pointer = { x: m.x, y: m.y, tool: m.tool };
            p.button = m.button;
            p.sel = m.sel;
            pushCollaborators();
          }
        }
      };
      ws.onclose = (ev) => {
        if (stop) return;
        if (shouldReturnToLogin(ev.code, session.exp, Date.now())) {
          // accesso scaduto (detto dal server, o scaduto durante uno standby o una caduta di rete): niente ritentativi, si torna al login
          stop = true;
          onExpired();
          return;
        }
        setStatus("offline");
        // dopo due tentativi falliti si chiede al server se l'accesso vale ancora (rifiutato, revocato o di un'altra board: login, non "offline" per sempre)
        if (retry >= 2) {
          fetch(`/auth/check?room=${encodeURIComponent(session.room)}`, { headers: { Authorization: `Bearer ${session.token}` } })
            .then(async (r) => {
              if (r.status === 401 && !stop) {
                const aula = closedAula(await r.json().catch(() => null));
                stop = true;
                window.clearTimeout(timer);
                if (aula) onBackToAula(aula);
                else onExpired();
              }
            })
            .catch(() => undefined);
        }
        timer = window.setTimeout(open, Math.min(8000, 500 * 2 ** retry++));
      };
    };
    open();
    return () => {
      stop = true;
      window.clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [api, session.room, session.token, readonly, applyRemote, flush, pushCollaborators, onExpired, onGoto, onBackToAula]);

  const lastPtr = useRef(0);
  return (
    <div className="board-root">
      <div className="board-bar">
        <div className="board-brand">
          <b>
            Cube<span>Academy</span> Board
          </b>
          <span className="board-room" title="Aula in cui sei collegato">
            AULA: <b>{where?.aula ?? session.room}</b>
          </span>
        </div>
        <div className="board-burger-wrap">
          <span
            className={`board-dot ${status === "online" ? "chip-ok" : status === "offline" ? "chip-bad" : "chip-wait"}`}
            role="img"
            aria-label={status === "online" ? "in linea" : status === "offline" ? "offline" : "connessione in corso"}
          />
          <button
            type="button"
            className="board-burger"
            aria-label={menu ? "Chiudi il menu" : "Apri il menu"}
            aria-expanded={menu}
            aria-controls="board-menu"
            onClick={() => setMenu((v) => !v)}
          >
            {menu ? "✕" : "☰"}
          </button>
        </div>
        <div className="board-gadgets">
          <TimerPill state={timer.state} offsetMs={timer.offsetMs} canControl={session.role === "editor"} send={send} />
          {VOTING_ENABLED && <VotePanel votes={votes} myVotes={myVotes} isEditor={session.role === "editor"} canVote={!readonly} send={send} budgetDraft={budgetDraft} setBudgetDraft={setBudgetDraft} />}
        </div>
        <div id="board-menu" className={`board-meta${menu ? " open" : ""}`}>
          {status !== "online" && ( // "in linea" non si scrive: basta il pallino verde; si avvisa solo se manca la connessione
            <span className={`chip ${status === "offline" ? "chip-bad" : "chip-wait"}`}>{status === "offline" ? "offline" : "connessione…"}</span>
          )}
          <span className="chip">{readonly ? "sola lettura" : participant ? "modifica i propri oggetti" : "può modificare tutto"}</span>
          <span className="board-user">{session.name}</span>
          {where && <span className="chip chip-room">{where.n !== null ? `Stanza ${where.n}` : "Aula"}</span>}
          {session.role === "editor" && (
            <>
              <button className="chip chip-btn" onClick={() => { setPanel(panel === "stanze" ? null : "stanze"); setMenu(false); }}>
                Stanze
              </button>
              {where && where.n === null && (
                <button className="chip chip-btn" onClick={() => { setPanel(panel === "invita" ? null : "invita"); setMenu(false); }}>
                  Invita
                </button>
              )}
            </>
          )}
          {onLogout && (
            <button className="chip chip-btn" onClick={() => { setMenu(false); onLogout(); }} title="Esci e cancella i dati ricordati su questo dispositivo">
              Esci
            </button>
          )}
        </div>
      </div>
      <div className="board-canvas">
        <Excalidraw
          excalidrawAPI={(a: any) => { setApiBoth(a); if (import.meta.env.DEV) (window as any).__api = a; }}
          langCode="it-IT"
          viewModeEnabled={readonly}
          isCollaborating
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false } }}
          onChange={(els: readonly any[], appState: any) => {
            if (participant) {
              // un partecipante non seleziona oggetti altrui (non può spostarli né cancellarli)
              const sel = appState.selectedElementIds as Record<string, boolean>;
              const mine = els.filter((e) => sel[e.id] && foreign(e));
              if (mine.length) {
                const next = { ...sel };
                for (const e of mine) delete next[e.id];
                apiRef.current?.updateScene({ appState: { selectedElementIds: next } });
              }
            }
            if (votesActiveRef.current) scheduleVoteView();
            if (!readonly && flushTimer.current === null) flushTimer.current = window.setTimeout(flush, 60);
          }}
          onPointerUpdate={(p: any) => {
            const now = performance.now();
            if (now - lastPtr.current < 40) return;
            lastPtr.current = now;
            send({ t: "ptr", x: p.pointer.x, y: p.pointer.y, tool: p.pointer.tool, button: p.button, sel: Object.keys(apiRef.current?.getAppState().selectedElementIds || {}) });
          }}
        >
          {/* menu a tre linee senza i collegamenti a Excalidraw (Excalidraw+, GitHub, Discord, X) */}
          <MainMenu>
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.CommandPalette />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ToggleTheme />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
        {panel === "stanze" && (
          <Rooms presence={presence} aula={where?.aula ?? session.room} here={session.room} error={roomsErr} send={send} clearError={() => setRoomsErr(null)} onClose={() => setPanel(null)} />
        )}
        {panel === "invita" && <Invite room={session.room} token={session.token} onClose={() => setPanel(null)} />}
        {votesActive && <VoteLayer notes={voteView.notes} view={voteView.view} votes={votes} myVotes={myVotes} canVote={!readonly} send={send} />}
        {!readonly && api && (
          <div className="board-palette" role="toolbar" aria-label="Note e frame">
            <span className="pal-label">Nota</span>
            {NOTE_COLORS.map((c) => (
              <button key={c.bg} className="pal-note" style={{ background: c.bg }} title={`Nota adesiva ${c.name.toLowerCase()}`} aria-label={`Nota adesiva ${c.name.toLowerCase()}`} onClick={() => addNote(c.bg)} />
            ))}
            <span className="pal-sep" />
            <button className="pal-frame" title="Aggiungi un frame (area per raggruppare o presentare)" onClick={addFrame}>
              <span aria-hidden>▭</span> Frame
            </button>
            <span className="pal-menu">
              <button className="pal-frame" aria-haspopup="menu" aria-expanded={tplOpen} title="Inserisci un template di board" onClick={() => setTplOpen((o) => !o)}>
                <span aria-hidden>▤</span> Template
              </button>
              {tplOpen && (
                <div className="tpl-menu" role="menu">
                  {TEMPLATES.map((t) => (
                    <button key={t.id} role="menuitem" onClick={() => addTemplate(t)}>
                      {t.name}
                    </button>
                  ))}
                </div>
              )}
            </span>
            <label className="pal-frame pal-photo" title="Aggiungi una foto dal dispositivo o dalla fotocamera">
              <span aria-hidden>🖼</span> Foto
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                hidden
                onChange={(e) => {
                  void addPhotos(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            {session.role === "editor" && (
              <>
                <span className="pal-sep" />
                <button className="pal-frame" title="Blocca gli oggetti selezionati: non si selezionano più e non coprono ciò che sta sotto (per sbloccare: tasto destro, oppure «Sblocca tutto» dal menu del foglio)" onClick={lockSelected}>
                  <span aria-hidden>🔒</span> Blocca
                </button>
                <button className="pal-frame" title="Scarica questa board in un file .excalidraw (oggetti e immagini)" onClick={saveBoard}>
                  <span aria-hidden>⭳</span> Salva
                </button>
                <label className="pal-frame pal-photo" title="Aggiungi a questa board il contenuto di un file .excalidraw salvato">
                  <span aria-hidden>⭱</span> Importa
                  <input
                    type="file"
                    accept=".excalidraw,application/json"
                    hidden
                    onChange={(e) => {
                      void importBoard(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
