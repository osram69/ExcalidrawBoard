// Logica pura del pannello delle stanze (provata in Node, senza React).
export interface PresencePerson {
  key: string;
  name: string;
  role: "editor" | "participant" | "viewer";
}
export interface RoundInfo {
  round: number;
  createdAt: number;
  name?: string; // nome scelto dal trainer
  rooms: { n: number; id: string; members: { key: string; name: string }[] }[];
}
export interface PresenceInfo {
  rooms: Record<string, PresencePerson[]>;
  current: RoundInfo | null;
  history: RoundInfo[];
}

/** Come si chiama un turno: il nome scelto dal trainer, altrimenti "Turno n". */
export const roundLabel = (r: Pick<RoundInfo, "round" | "name">): string => r.name || `Turno ${r.round}`;

/** Giorno e ora di un turno, per esempio "25/11/2026, 18:30" (fuso del browser, o quello indicato). */
export function formatWhen(ms: number, timeZone?: string): string {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
}

/** Dove si trova una board: "Aula", "Stanza n" (turno aperto), "Stanza n (nome del turno)" (turni passati) o il suo nome. */
export function placeLabel(boardId: string, aula: string, p: PresenceInfo | null): string {
  if (boardId === aula) return "Aula";
  const cur = p?.current?.rooms.find((r) => r.id === boardId);
  if (cur) return `Stanza ${cur.n}`;
  for (const h of p?.history ?? []) {
    const r = h.rooms.find((x) => x.id === boardId);
    if (r) return `Stanza ${r.n} (${roundLabel(h)})`;
  }
  return boardId;
}
