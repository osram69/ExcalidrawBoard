import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkBySize, exportFileName, exportJSON, prepareImport } from "./archive.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const el = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "rectangle", x: 100, y: 100, width: 50, height: 50, isDeleted: false, groupIds: [], boundElements: null, ...extra });
const counter = () => {
  let n = 0;
  return () => `n${++n}`;
};
const ok = (r: ReturnType<typeof prepareImport>) => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

test("esporta: toglie i cancellati e il proprietario, e tiene solo le immagini usate", () => {
  const out = JSON.parse(
    exportJSON(
      [el("a", { customData: { owner: "u-1", kind: "nota", author: "Anna" } }), el("b", { isDeleted: true }), el("i", { type: "image", fileId: "f1" })],
      { f1: { id: "f1", mimeType: "image/png", dataURL: PNG, created: 5 }, f2: { id: "f2", mimeType: "image/png", dataURL: PNG, created: 6 } }
    )
  );
  assert.equal(out.type, "excalidraw");
  assert.deepEqual(out.elements.map((e: any) => e.id), ["a", "i"]);
  assert.deepEqual(out.elements[0].customData, { kind: "nota", author: "Anna" });
  assert.deepEqual(Object.keys(out.files), ["f1"]);
});

test("esporta e reimporta: stesso contenuto, identificativi nuovi, legami tra oggetti conservati", () => {
  const file = exportJSON(
    [
      el("box", { boundElements: [{ id: "txt", type: "text" }, { id: "arr", type: "arrow" }], groupIds: ["g1"], frameId: "fr" }),
      el("txt", { type: "text", containerId: "box", groupIds: ["g1"] }),
      el("arr", { type: "arrow", startBinding: { elementId: "box", focus: 0, gap: 1 }, endBinding: { elementId: "fuori", focus: 0, gap: 1 } }),
      el("fr", { type: "frame" }),
      el("img", { type: "image", fileId: "f1" }),
    ],
    { f1: { id: "f1", mimeType: "image/png", dataURL: PNG, created: 1 } }
  );
  const r = ok(prepareImport(file, { x: 0, y: 0 }, counter()));
  const byType = (t: string) => r.elements.find((e) => e.type === t)!;
  const box = r.elements.find((e) => e.type === "rectangle")!;
  assert.equal(r.elements.length, 5);
  assert.ok(r.elements.every((e) => /^n\d+$/.test(e.id)), "tutti gli id sono nuovi");
  assert.equal(byType("text").containerId, box.id);
  assert.deepEqual(box.boundElements.map((b: any) => b.id).sort(), [byType("text").id, byType("arrow").id].sort());
  assert.equal(byType("arrow").startBinding.elementId, box.id);
  assert.equal(byType("arrow").endBinding, null, "un legame verso un oggetto che non c'è si toglie");
  assert.equal(box.frameId, byType("frame").id);
  assert.equal(box.groupIds[0], byType("text").groupIds[0], "il gruppo resta unito");
  assert.notEqual(box.groupIds[0], "g1");
  assert.equal(r.files.length, 1);
  assert.equal(byType("image").fileId, r.files[0].id);
  assert.notEqual(r.files[0].id, "f1");
});

test("importa: centra il contenuto sul punto indicato, senza link né proprietario, con versione nuova", () => {
  const file = JSON.stringify({ type: "excalidraw", elements: [el("a", { x: 0, y: 0, width: 100, height: 100, link: "https://x.it", customData: { owner: "u-9" } }), el("b", { x: 300, y: 100, width: 100, height: 100 })] });
  const r = ok(prepareImport(file, { x: 1000, y: 500 }, counter()));
  const xs = r.elements.map((e) => [e.x, e.x + e.width]);
  const ys = r.elements.map((e) => [e.y, e.y + e.height]);
  assert.equal((Math.min(...xs.flat()) + Math.max(...xs.flat())) / 2, 1000);
  assert.equal((Math.min(...ys.flat()) + Math.max(...ys.flat())) / 2, 500);
  assert.equal(r.elements[0].link, undefined);
  assert.equal(r.elements[0].customData, undefined);
  assert.equal(r.elements[0].version, 1);
  assert.equal(r.elements[0].index, null);
});

test("importa: scarta ciò che il server rifiuterebbe e lo conta", () => {
  const big = "data:image/png;base64," + "A".repeat(10 * 1024 * 1024 + 1);
  const file = JSON.stringify({
    type: "excalidraw",
    elements: [el("ok"), el("i1", { type: "iframe" }), el("e1", { type: "embeddable" }), el("nan", { x: "boh" }), el("x", { isDeleted: true }), el("img1", { type: "image", fileId: "svg" }), el("img2", { type: "image", fileId: "grande" })],
    files: { svg: { id: "svg", mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }, grande: { id: "grande", mimeType: "image/png", dataURL: big } },
  });
  const r = ok(prepareImport(file, { x: 0, y: 0 }, counter()));
  assert.equal(r.elements.length, 1);
  assert.deepEqual(r.scartati, { tipo: 3, immagini: 2, imageMissing: 2 });
  assert.equal(r.files.length, 0);
});

test("importa: file non validi o non di Excalidraw danno un errore chiaro", () => {
  assert.match((prepareImport("non json", { x: 0, y: 0 }) as any).error, /JSON/);
  assert.match((prepareImport(JSON.stringify({ type: "altro", elements: [] }), { x: 0, y: 0 }) as any).error, /Excalidraw/);
  assert.match((prepareImport(JSON.stringify({ type: "excalidraw", elements: Array.from({ length: 5001 }, (_, i) => el(`e${i}`)) }), { x: 0, y: 0 }) as any).error, /Troppi/);
  assert.deepEqual(ok(prepareImport(JSON.stringify({ type: "excalidraw", elements: [] }), { x: 0, y: 0 })).elements, [], "una board vuota si importa senza errori");
});

test("chunkBySize: rispetta numero e peso, senza perdere elementi", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ i, pad: "x".repeat(100) }));
  const byCount = chunkBySize(items, 1e9, 4);
  assert.deepEqual(byCount.map((c) => c.length), [4, 4, 2]);
  const bySize = chunkBySize(items, 350, 100);
  assert.ok(bySize.every((c) => c.length <= 3));
  assert.deepEqual(bySize.flat(), items);
  assert.deepEqual(chunkBySize([{ big: "y".repeat(1000) }], 100, 10).length, 1, "un elemento più grande del limite viaggia da solo");
  assert.deepEqual(chunkBySize([], 10, 10), []);
});

test("nome del file: aula e data", () => {
  assert.equal(exportFileName("isaqb-dic26", new Date("2026-12-03T10:00:00Z")), "isaqb-dic26-2026-12-03.excalidraw");
});
