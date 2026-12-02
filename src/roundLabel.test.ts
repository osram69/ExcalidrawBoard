import assert from "node:assert/strict";
import { test } from "node:test";
import { formatWhen, placeLabel, roundLabel, type PresenceInfo } from "./roomsLogic.ts";

test("roundLabel: il nome scelto dal trainer, altrimenti 'Turno n'", () => {
  assert.equal(roundLabel({ round: 3 }), "Turno 3");
  assert.equal(roundLabel({ round: 3, name: "Esercizio UML" }), "Esercizio UML");
});

test("formatWhen: giorno, mese, anno e ora in italiano (fuso scelto)", () => {
  const ms = Date.UTC(2026, 10, 25, 18, 30);
  assert.match(formatWhen(ms, "UTC"), /25\/11\/2026.*18:30/);
  assert.equal(formatWhen(Number.NaN, "UTC"), "");
});

test("placeLabel: la stanza di un turno passato porta il nome del turno", () => {
  const p: PresenceInfo = {
    rooms: {},
    current: null,
    history: [{ round: 1, createdAt: 1, name: "Esercizio UML", rooms: [{ n: 2, id: "a-r1-s2", members: [] }] }, { round: 2, createdAt: 2, rooms: [{ n: 1, id: "a-r2-s1", members: [] }] }],
  };
  assert.equal(placeLabel("a-r1-s2", "a", p), "Stanza 2 (Esercizio UML)");
  assert.equal(placeLabel("a-r2-s1", "a", p), "Stanza 1 (Turno 2)");
});
