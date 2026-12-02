// Turni: data e ora di creazione e nome facoltativo (dato alla creazione o cambiato dopo dal trainer).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gotoOf, startFixture } from "./rooms-fixture.ts";

test("turno: data di creazione e nome scelto dal trainer, ripulito e limitato", async () => {
  const fx = await startFixture();
  try {
    const before = Date.now();
    const { t, kids } = await fx.aulaConAllievi("nm1", ["anna"]);
    t.send({ t: "rooms-create", rooms: 2, assign: { anna: 1 }, name: "  Esercizio   UML \n" + "x".repeat(200) });
    await gotoOf(kids[0]);
    const p = await t.waitFor((m) => m.t === "presence" && m.current?.round === 1);
    assert.ok(p.current.createdAt >= before && p.current.createdAt <= Date.now());
    assert.match(p.current.name, /^Esercizio UML x+$/);
    assert.equal(p.current.name.length, 60);
    await Promise.all([t.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});

test("turno: senza nome (o con nome non valido) il campo manca; il nome si cambia dopo, ma solo da un trainer", async () => {
  const fx = await startFixture();
  try {
    const { t, kids } = await fx.aulaConAllievi("nm2", ["anna"]);
    t.send({ t: "rooms-create", rooms: 2, assign: { anna: 1 }, name: 42 });
    await gotoOf(kids[0]);
    const p = await t.waitFor((m) => m.t === "presence" && m.current?.round === 1);
    assert.equal(p.current.name, undefined);
    // uno studente non rinomina
    kids[0].send({ t: "rooms-rename", round: 1, name: "Hack" });
    t.send({ t: "rooms-rename", round: 1, name: "Architettura" });
    const q = await t.waitFor((m) => m.t === "presence" && m.current?.name);
    assert.equal(q.current.name, "Architettura");
    // un nome vuoto lo toglie; un turno che non esiste dà errore
    t.send({ t: "rooms-rename", round: 1, name: "   " });
    const r = await t.waitFor((m) => m.t === "presence" && m.current && m.current.name === undefined && t.msgs.some((x) => x.t === "presence" && x.current?.name === "Architettura"));
    assert.equal(r.current.name, undefined);
    t.send({ t: "rooms-rename", round: 99, name: "X" });
    await t.waitFor((m) => m.t === "rooms-error");
    await Promise.all([t.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});

test("turno: il nome compare anche tra i turni chiusi", async () => {
  const fx = await startFixture();
  try {
    const { t, kids } = await fx.aulaConAllievi("nm3", ["anna"]);
    t.send({ t: "rooms-create", rooms: 2, assign: { anna: 1 }, name: "Prima prova" });
    await gotoOf(kids[0]);
    await t.waitFor((m) => m.t === "presence" && m.current?.round === 1);
    t.send({ t: "rooms-close" });
    const p = await t.waitFor((m) => m.t === "presence" && m.current === null && m.history.length === 1);
    assert.equal(p.history[0].name, "Prima prova");
    assert.equal(typeof p.history[0].createdAt, "number");
    await Promise.all([t.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});
