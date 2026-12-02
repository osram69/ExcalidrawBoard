// Turni precedenti: nell'elenco del trainer il più recente sta in cima.
import assert from "node:assert/strict";
import { test } from "node:test";
import { writeCourse, writeParent } from "./course-data.ts";
import { roomDir } from "./rooms.ts";
import { connect } from "./test-client.ts";
import { startFixture } from "./rooms-fixture.ts";

test("presenza: i turni chiusi arrivano dal più recente al più vecchio", async () => {
  const fx = await startFixture();
  try {
    const mk = (round: number) => ({ round, open: false, createdAt: round, rooms: [{ n: 1, id: `aula1-r${round}-s1`, members: [] }] });
    writeCourse(roomDir(fx.srv.dataDir, "aula1"), { round: 3, rounds: [mk(1), mk(2), mk(3)] });
    for (const r of [1, 2, 3]) writeParent(roomDir(fx.srv.dataDir, `aula1-r${r}-s1`), { aula: "aula1", round: r, n: 1 });
    const t = await connect(fx.srv.url, "aula1", fx.trainer("aula1"));
    const p = await t.waitFor((m) => m.t === "presence");
    assert.deepEqual(p.history.map((h: any) => h.round), [3, 2, 1]);
    await t.close();
  } finally {
    fx.stop();
  }
});
