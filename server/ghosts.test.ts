// Collegamenti "fantasma": un allievo spostato in stanza compare ancora in aula perché il vecchio collegamento non si è chiuso (rete caduta, standby).
import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocket } from "ws";
import { connect, tokenFor } from "./test-client.ts";
import { peopleIn, pause, SECRET, startFixture } from "./rooms-fixture.ts";
import { startServer } from "./test-server.ts";

test("presenza: un allievo con due collegamenti compare solo dove è entrato per ultimo", async () => {
  const fx = await startFixture();
  try {
    const [r1] = fx.seedCourse("aula1", { 1: ["anna"] });
    const { t, kids } = await fx.aulaConAllievi("aula1", ["anna", "bruno"]);
    // il collegamento di Anna in aula resta aperto (fantasma) mentre lei è già nella stanza
    const inRoom = await connect(fx.srv.url, r1, fx.student(r1, "anna", "Anna"));
    const p = await t.waitFor((m) => m.t === "presence" && peopleIn(m, r1).includes("anna"));
    assert.deepEqual(peopleIn(p, "aula1"), ["bruno", "trainer"], "Anna non deve comparire anche in aula");
    assert.deepEqual(peopleIn(p, r1), ["anna"]);
    // se la stanza si chiude, Anna torna in aula e allora compare lì
    await inRoom.close();
    const back = await t.waitFor((m) => m.t === "presence" && !peopleIn(m, r1).includes("anna") && ["anna", "bruno"].every((u) => peopleIn(m, "aula1").includes(u)));
    assert.deepEqual(peopleIn(back, "aula1"), ["anna", "bruno", "trainer"]);
    await Promise.all([t.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});

test("presenza: due trainer con lo stesso account restano entrambi visibili (non si nascondono i trainer)", async () => {
  const fx = await startFixture();
  try {
    const { t, kids } = await fx.aulaConAllievi("aula2", []);
    const t2 = await connect(fx.srv.url, "aula2", fx.trainer("aula2"));
    const p = await t.waitFor((m) => m.t === "presence" && (m.rooms["aula2"] ?? []).length === 2);
    assert.equal(p.rooms["aula2"].length, 2);
    await Promise.all([t.close(), t2.close(), ...kids.map((k) => k.close())]);
  } finally {
    fx.stop();
  }
});

test("collegamento morto: il server chiude chi non risponde ai controlli periodici", async () => {
  const srv = await startServer({ BOARD_SECRET: SECRET, HEARTBEAT_MS: "100" });
  try {
    const ws = new WebSocket(`${srv.url.replace("http", "ws")}/connect/aula3?t=${encodeURIComponent(tokenFor(SECRET, "aula3", "participant", "anna", "Anna"))}`, { autoPong: false });
    const closed = new Promise<number>((res) => ws.on("close", (code) => res(code)));
    await new Promise((res) => ws.once("open", res));
    const code = await Promise.race([closed, pause(3000).then(() => -1)]);
    assert.notEqual(code, -1, "il collegamento morto doveva essere chiuso dal server");
  } finally {
    srv.stop();
  }
});
