// Salva e importa una board come file `.excalidraw` (il formato standard di Excalidraw: si apre anche su excalidraw.com).
// Logica pura, senza Excalidraw né DOM, così si prova con i test. L'import non sovrascrive niente: aggiunge oggetti nuovi,
// con identificativi nuovi, al centro della vista, e li fa risultare del trainer che importa (il proprietario lo mette il server).

/** Stessi tipi che il server accetta (niente embeddable/iframe: contenuti esterni). */
const TYPES = new Set(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image", "frame"]);
const IMG = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/; // niente SVG
export const MAX_IMPORT_CHARS = 40 * 1024 * 1024;
export const MAX_ELEMENTS = 5000; // come il server: oltre, scarterebbe in silenzio
export const MAX_IMAGE = 10 * 1024 * 1024; // una singola immagine (dataURL), come il server

type Json = Record<string, any>;

const clean = (e: Json): Json => {
  const n: Json = { ...e };
  if (n.customData && typeof n.customData === "object") {
    const { owner: _owner, ...rest } = n.customData; // il proprietario è un dato interno del server
    if (Object.keys(rest).length) n.customData = rest;
    else delete n.customData;
  }
  return n;
};

/** Contenuto del file da scaricare: solo oggetti non cancellati e solo le immagini che servono. */
export function exportJSON(elements: readonly Json[], files: Record<string, Json>): string {
  const els = elements.filter((e) => !e.isDeleted).map(clean);
  const used = new Set(els.filter((e) => e.type === "image" && e.fileId).map((e) => e.fileId as string));
  const outFiles: Record<string, Json> = {};
  for (const id of used) {
    const f = files[id];
    if (f?.dataURL) outFiles[id] = { id, mimeType: f.mimeType, dataURL: f.dataURL, created: f.created };
  }
  return JSON.stringify({ type: "excalidraw", version: 2, source: "cube-academy-board", elements: els, appState: { viewBackgroundColor: "#ffffff", gridSize: null }, files: outFiles });
}

export interface ImportResult {
  elements: Json[];
  files: { id: string; mimeType: string; dataURL: string; created: number }[];
  scartati: { tipo: number; immagini: number; imageMissing: number };
}

const defaultId = () => crypto.randomUUID().replace(/-/g, "");
const finite = (...v: unknown[]) => v.every((x) => typeof x === "number" && Number.isFinite(x));

/**
 * Legge un file `.excalidraw` e lo prepara per la board: identificativi nuovi (anche di gruppi, immagini e collegamenti tra
 * oggetti), nessun proprietario né link, posizione centrata su `center`. Gli oggetti che il server rifiuterebbe vengono scartati e contati.
 */
export function prepareImport(text: string, center: { x: number; y: number }, newId: () => string = defaultId): ImportResult | { error: string } {
  if (text.length > MAX_IMPORT_CHARS) return { error: "Il file è troppo grande (massimo 40 MB)." };
  let j: Json;
  try {
    j = JSON.parse(text);
  } catch {
    return { error: "Il file non è un JSON valido." };
  }
  if (!j || j.type !== "excalidraw" || !Array.isArray(j.elements)) return { error: "Non è un file di Excalidraw (.excalidraw)." };
  if (j.elements.length > MAX_ELEMENTS * 2) return { error: `Troppi oggetti (massimo ${MAX_ELEMENTS}).` };

  const scartati = { tipo: 0, immagini: 0, imageMissing: 0 };

  // immagini valide, con identificativo nuovo
  const fileMap = new Map<string, string>();
  const files: ImportResult["files"] = [];
  const src: Json = j.files && typeof j.files === "object" ? j.files : {};
  for (const [key, f] of Object.entries<Json>(src)) {
    if (!f || typeof f.dataURL !== "string") continue;
    if (f.dataURL.length > MAX_IMAGE || !IMG.test(f.dataURL)) {
      scartati.immagini++;
      continue;
    }
    const id = newId();
    fileMap.set(String(f.id ?? key), id);
    files.push({ id, mimeType: String(f.mimeType || f.dataURL.slice(5, f.dataURL.indexOf(";"))).slice(0, 40), dataURL: f.dataURL, created: Number(f.created) || Date.now() });
  }

  // elementi da tenere
  const kept: Json[] = [];
  for (const e of j.elements as Json[]) {
    if (!e || typeof e !== "object" || typeof e.id !== "string" || e.isDeleted) continue;
    if (!TYPES.has(e.type) || !finite(e.x, e.y, e.width, e.height)) {
      scartati.tipo++;
      continue;
    }
    if (e.type === "image" && !fileMap.has(String(e.fileId))) {
      scartati.imageMissing++;
      continue;
    }
    kept.push(e);
  }
  if (kept.length > MAX_ELEMENTS) return { error: `Troppi oggetti (${kept.length}, massimo ${MAX_ELEMENTS}).` };

  const idMap = new Map(kept.map((e) => [e.id as string, newId()]));
  const groupMap = new Map<string, string>();
  for (const e of kept) for (const g of Array.isArray(e.groupIds) ? e.groupIds : []) if (typeof g === "string" && !groupMap.has(g)) groupMap.set(g, newId());

  // spostamento: il centro del contenuto va al centro della vista
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of kept) {
    minX = Math.min(minX, e.x);
    minY = Math.min(minY, e.y);
    maxX = Math.max(maxX, e.x + e.width);
    maxY = Math.max(maxY, e.y + e.height);
  }
  const dx = kept.length ? Math.round(center.x - (minX + maxX) / 2) : 0;
  const dy = kept.length ? Math.round(center.y - (minY + maxY) / 2) : 0;
  const link = (b: unknown) => (b && typeof b === "object" && idMap.has((b as Json).elementId) ? { ...(b as Json), elementId: idMap.get((b as Json).elementId) } : null);

  const elements = kept.map((e) => {
    const n = clean(e);
    n.id = idMap.get(e.id)!;
    n.x = e.x + dx;
    n.y = e.y + dy;
    n.groupIds = (Array.isArray(e.groupIds) ? e.groupIds : []).map((g: string) => groupMap.get(g)).filter(Boolean);
    n.frameId = e.frameId && idMap.has(e.frameId) ? idMap.get(e.frameId) : null;
    n.containerId = e.containerId && idMap.has(e.containerId) ? idMap.get(e.containerId) : null;
    n.boundElements = Array.isArray(e.boundElements) ? e.boundElements.filter((b: Json) => b && idMap.has(b.id)).map((b: Json) => ({ ...b, id: idMap.get(b.id) })) : null;
    if (e.type === "arrow") {
      n.startBinding = link(e.startBinding);
      n.endBinding = link(e.endBinding);
    }
    if (e.type === "image") n.fileId = fileMap.get(String(e.fileId));
    delete n.link; // collegamenti ipertestuali: non si portano dentro la board
    n.isDeleted = false;
    n.index = null; // Excalidraw lo riassegna
    n.version = 1;
    n.versionNonce = Math.floor(Math.random() * 2 ** 31);
    n.updated = Date.now();
    return n;
  });
  return { elements, files: files.filter((f) => kept.some((e) => e.type === "image" && fileMap.get(String(e.fileId)) === f.id)), scartati };
}

/** Divide in blocchi per numero e per peso, per non superare i limiti di un singolo messaggio del server. */
export function chunkBySize<T>(items: readonly T[], maxBytes: number, maxCount: number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const it of items) {
    const s = JSON.stringify(it).length + 1;
    if (cur.length && (cur.length >= maxCount || size + s > maxBytes)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(it);
    size += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

export const exportFileName = (room: string, now = new Date()) => `${room}-${now.toISOString().slice(0, 10)}.excalidraw`;
