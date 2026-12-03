// Eliminare un turno chiuso: solo trainer, solo turni chiusi e senza nessuno dentro; cancella stanze e disegni, non le altre cose.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeCourse, writeParent } from "./course-data.ts";
import { roomDir } from "./rooms.ts";
import { connect } from "./test-client.ts";
import { elem, gotoOf, pause, startFixture } from "./rooms-fixture.ts";

test("elimina un turno chiuso: spariscono stanze e cartelle, l'aula e gli altri turni restano; il turno aperto e gli studenti no", async () => {
  const fx = await startFixture();
  try {
    const { t, kids } = await fx.aulaConAllievi("del1", ["anna"]);
    t.send({ t: "rooms-create", rooms: 2, assign: { anna: 1 }, name: "Primo" });
    await gotoOf(kids[0]);
    await t.waitFor((m) => m.t === "presence" && m.current?.round === 1);
    const stanze = ["del1-r1-s1", "del1-r1-s2"];
    assert.ok(stanze.every((s) => fx.roomsOnDisk().includes(s)));

    // il turno aperto non si elimina
    t.send({ t: "rooms-delete", round: 1 });
    assert.match((await t.waitFor((m) => m.t === "rooms-error")).motivo, /aperto/);

    t.send({ t: "rooms-close" });
    await t.waitFor((m) => m.t === "presence" && m.current === null && m.history.length === 1);

    // uno studente non elimina (nessuna risposta, niente cambia)
    kids[0].send({ t: "rooms-delete", round: 1 });
    await pause();
    assert.ok(stanze.every((s) => fx.roomsOnDisk().includes(s)));

    t.send({ t: "rooms-delete", round: 99 });
    assert.match((await t.waitFor((m) => m.t === "rooms-error" && /non valido/.test(m.motivo))).motivo, /non valido/);

    t.send({ t: "rooms-delete", round: 1 });
    const p = await t.waitFor((m) => m.t === "presence" && m.current === null && m.history.length === 0);
    assert.equal(p.history.length, 0);
    await pause();
    assert.ok(stanze.every((s) => !fx.roomsOnDisk().includes(s)), "le cartelle delle stanze sono state tolte");
    assert.ok(fx.roomsOnDisk().includes("del1"), "l'aula resta");
    await Promise.all([t.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});

test("elimina: non se un trainer è dentro una stanza del turno; non tocca cartelle che non sono figlie dell'aula", async () => {
  const fx = await startFixture();
  try {
    const [s1] = fx.seedCourse("del2", { 1: ["anna"] }, false);
    // una cartella "altrui" citata (per errore o per manomissione) nel course.json di questa aula, figlia di un'altra aula
    const altra = "altra-r1-s1";
    writeParent(roomDir(fx.srv.dataDir, altra), { aula: "altra", round: 1, n: 1 });
    fs.writeFileSync(path.join(roomDir(fx.srv.dataDir, altra), "scene.json"), "{}");
    writeCourse(roomDir(fx.srv.dataDir, "del2"), {
      round: 2,
      rounds: [
        { round: 1, open: false, createdAt: 1, rooms: [{ n: 1, id: s1, members: [{ key: "anna", name: "anna" }] }] },
        { round: 2, open: false, createdAt: 2, rooms: [{ n: 1, id: altra, members: [] }] },
      ],
    });
    const t = await connect(fx.srv.url, "del2", fx.trainer("del2"));
    const dentro = await connect(fx.srv.url, s1, fx.trainer(s1));
    await t.waitFor((m) => m.t === "presence");
    t.send({ t: "els", els: [elem("x1")] });

    t.send({ t: "rooms-delete", round: 1 });
    assert.match((await t.waitFor((m) => m.t === "rooms-error")).motivo, /collegato/);
    assert.ok(fx.roomsOnDisk().includes(s1));

    await dentro.close();
    await pause();
    t.send({ t: "rooms-delete", round: 2 });
    await t.waitFor((m) => m.t === "presence" && m.history.length === 1);
    await pause();
    assert.ok(fx.roomsOnDisk().includes(altra), "la cartella di un'altra aula non si tocca");
    await t.close();
  } finally {
    fx.stop();
  }
});
