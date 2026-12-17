#!/usr/bin/env node
// Regression script for src/app/image-attach.js — which drags the composer
// takes as an image drop (#50), and which Files a paste/drop DataTransfer
// carries.
// Run: node tests/test-image-attach.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src  = readFileSync(join(root, "src/app/image-attach.js"), "utf8");
const win  = {};
// eslint-disable-next-line no-new-func
new Function("window", src)(win);
const I = win.OMP_IMAGES;

let passed = 0;
function check(label, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`FAILED: ${label}`);
    throw err;
  }
  passed++;
}

const file = (name, type) => ({ name, type });
const fileItem = f => ({ kind: "file", type: f.type, getAsFile: () => f });
// Older WebKit hands `types` over as a DOMStringList, not an array.
const domStringList = (...xs) => ({ length: xs.length, ...xs, item: i => xs[i], contains: x => xs.includes(x) });

check("a drag from the file manager is a file drag; a text or link drag is not", () => {
  assert.equal(I.carriesFiles({ types: ["Files"] }), true);
  assert.equal(I.carriesFiles({ types: domStringList("Files", "text/uri-list") }), true);
  assert.equal(I.carriesFiles({ types: ["text/plain", "text/html"] }), false, "a text selection keeps the textarea's own drop");
  assert.equal(I.carriesFiles({ types: ["text/uri-list"] }), false);
  assert.equal(I.carriesFiles(null), false);
  assert.equal(I.carriesFiles({}), false);
});

check("a stray drop is refused for a file anywhere, for a link only off an editable field", () => {
  const fileDrag = { types: ["Files"] };
  const linkDrag = { types: ["text/uri-list", "text/plain"] };
  const textDrag = { types: ["text/plain", "text/html"] };
  assert.equal(I.refusesStrayDrop(fileDrag, false), true);
  assert.equal(I.refusesStrayDrop(fileDrag, true), true, "a file never drops into a field as navigation");
  assert.equal(I.refusesStrayDrop(linkDrag, false), true, "a link dropped on the chat would open the system browser");
  assert.equal(I.refusesStrayDrop({ types: domStringList("text/uri-list") }, false), true);
  assert.equal(I.refusesStrayDrop(linkDrag, true), false, "a link dropped into the textarea goes in as text");
  assert.equal(I.refusesStrayDrop(textDrag, false), false, "a text selection keeps the browser's handling");
  assert.equal(I.refusesStrayDrop(null, false), false);
});

// Replays dragenter/dragleave/drop events that reached the drop zone and
// returns the hover after each one.
const hoverTrace = events => {
  let cur = null;
  return events.map(([type, target]) => (cur = I.dropHoverAfter(cur, type, target)));
};

check("crossing children inside the drop zone keeps the hover; leaving it ends it", () => {
  const zone = {}, textarea = {}, button = {};
  // Engines fire dragenter on the new element before dragleave on the old.
  const trace = hoverTrace([
    ["dragenter", zone],
    ["dragenter", textarea], ["dragleave", zone],
    ["dragenter", button], ["dragleave", textarea],
    ["dragenter", zone], ["dragleave", button],
    ["dragleave", zone],
  ]);
  assert.deepEqual(trace.map(h => h !== null), [true, true, true, true, true, true, true, false]);
});

check("a leave lost to a child removed mid-drag does not leave the hover stuck", () => {
  const zone = {}, sendButton = {}, abortButton = {};
  // The hovered send button unmounts when a turn starts: its dragleave goes
  // to the detached node and never reaches the zone.
  const trace = hoverTrace([
    ["dragenter", zone],
    ["dragenter", sendButton], ["dragleave", zone],
    ["dragenter", abortButton],
    ["dragenter", zone], ["dragleave", abortButton],
    ["dragleave", zone],
  ]);
  assert.equal(trace.at(-1), null);
});

check("a drop ends the hover; Escape over a child does too", () => {
  const zone = {}, textarea = {};
  assert.equal(hoverTrace([["dragenter", zone], ["dragenter", textarea], ["dragleave", zone], ["drop", textarea]]).at(-1), null);
  assert.equal(hoverTrace([["dragenter", zone], ["dragenter", textarea], ["dragleave", zone], ["dragleave", textarea]]).at(-1), null);
});

check("a drop yields only its images, from items", () => {
  const png = file("a.png", "image/png");
  const pdf = file("b.pdf", "application/pdf");
  const dt = { items: [fileItem(png), fileItem(pdf), { kind: "string", type: "text/plain" }], files: [png, pdf] };
  assert.deepEqual(I.imageFilesFromTransfer(dt), [png], "no duplicate from `files`, no pdf");
});

check("an engine that fills only `files` still yields the images", () => {
  const jpg = file("c.jpg", "image/jpeg");
  assert.deepEqual(I.imageFilesFromTransfer({ items: [], files: [jpg, file("d.txt", "text/plain")] }), [jpg]);
  assert.deepEqual(I.imageFilesFromTransfer({ files: [file("d.txt", "text/plain")] }), []);
  assert.deepEqual(I.imageFilesFromTransfer(null), []);
});

const pngs = n => Array.from({ length: n }, (_, i) => file(`${i}.png`, "image/png"));

check("a batch is split at the open room: 10 into an empty strip of 8 keeps 8; a full strip keeps none", () => {
  const cap = 8;
  const ten = pngs(10);
  const empty = I.splitByRoom(ten, cap);
  assert.deepEqual(empty.kept, ten.slice(0, cap));
  assert.deepEqual(empty.overflow, ten.slice(cap));
  const full = I.splitByRoom(ten, 0);
  assert.deepEqual(full.kept, []);
  assert.equal(full.overflow.length, 10);
  assert.deepEqual(I.splitByRoom(ten, -3).kept, [], "negative room (in-flight claims exceed the cap) keeps none");
  assert.deepEqual(I.splitByRoom(pngs(2), cap).overflow, []);
});

check("appending under the cap hands back what did not fit, and keeps the list when nothing did", () => {
  const cap = 8;
  const current = pngs(cap - 1);
  const added = pngs(3);
  const r = I.appendCapped(current, added, cap);
  assert.equal(r.list.length, cap);
  assert.deepEqual(r.list.slice(0, cap - 1), current);
  assert.deepEqual(r.list[cap - 1], added[0]);
  assert.deepEqual(r.overflow, added.slice(1));
  const none = I.appendCapped(pngs(cap), added, cap);
  assert.equal(none.list.length, cap);
  assert.deepEqual(none.overflow, added);
  const roomy = I.appendCapped([], added, cap);
  assert.deepEqual(roomy, { list: added, overflow: [] });
  const lowered = I.appendCapped(pngs(5), added, 3);
  assert.equal(lowered.list.length, 5, "a draft over a lowered limit keeps what it has");
  assert.deepEqual(lowered.overflow, added);
  assert.deepEqual(I.appendCapped(pngs(5), added, 10).overflow, [], "a higher limit takes the batch");
});

check("imageLimit rounds, clamps to the Settings bounds and falls back to the default for a non-number", () => {
  assert.deepEqual([I.IMAGE_LIMIT_DEFAULT, I.IMAGE_LIMIT_MIN, I.IMAGE_LIMIT_MAX], [10, 1, 25]);
  assert.equal(I.imageLimit(10), 10);
  assert.equal(I.imageLimit(1), 1);
  assert.equal(I.imageLimit(25), 25);
  assert.equal(I.imageLimit(0), 1);
  assert.equal(I.imageLimit(-4), 1);
  assert.equal(I.imageLimit(99), 25);
  assert.equal(I.imageLimit(7.6), 8);
  assert.equal(I.imageLimit(Infinity), 10);
  for (const bad of [NaN, undefined, null, "12", {}]) assert.equal(I.imageLimit(bad), 10, String(bad));
});

check("shrinkEdge steps the edge down by a quarter and stops at the floor", () => {
  assert.equal(I.shrinkEdge(2000), 1500);
  assert.equal(I.shrinkEdge(1500), 1125);
  let edge = 2000;
  let steps = 0;
  while (edge !== null) { const next = I.shrinkEdge(edge); assert.ok(next === null || (next < edge && next >= 256)); edge = next; steps++; }
  assert.ok(steps > 1 && steps < 20, "the sequence terminates");
  assert.equal(I.shrinkEdge(300), null, "the next step would fall below the 256 px floor");
  assert.equal(I.shrinkEdge(256), null);
});

check("the note merges rejected names: nothing rejected keeps the note, names are appended, never replaced", () => {
  assert.equal(I.addToNote(null, [], [], 10), null);
  const note = { cap: 8, overCap: ["b0.png"], unreadable: [] };
  assert.equal(I.addToNote(note, [], [], 10), note);
  assert.deepEqual(I.addToNote(null, ["a.png", ""], [], 10), { cap: 10, overCap: ["a.png", ""], unreadable: [] });
  assert.deepEqual(I.addToNote(note, ["a8.png"], ["bad.png"], 10), { cap: 10, overCap: ["b0.png", "a8.png"], unreadable: ["bad.png"] }, "the latest cap wins");
  assert.deepEqual(note, { cap: 8, overCap: ["b0.png"], unreadable: [] }, "the earlier note is not mutated");
});

const setClipboard = (clipboard) => Object.defineProperty(globalThis, "navigator", { value: { clipboard }, configurable: true });
const item = (types, getType) => ({ types, getType });

await (async () => {
  try {
    setClipboard(undefined);
    assert.deepEqual(await I.imageFilesFromClipboardAsync(), { files: [], unreadable: [] });
    setClipboard({ read: async () => { throw new Error("denied"); } });
    assert.deepEqual(await I.imageFilesFromClipboardAsync(), { files: [], unreadable: [] }, "a refused read is not reported");
    setClipboard({
      read: async () => [
        item(["text/plain"], async () => { throw new Error("not asked"); }),
        item(["image/png"], async () => new Blob(["x"], { type: "image/png" })),
        item(["image/jpeg"], async () => { throw new Error("unreadable"); }),
      ],
    });
    const r = await I.imageFilesFromClipboardAsync();
    assert.deepEqual(r.files.map(f => f.name), ["clipboard.png"]);
    assert.deepEqual(r.unreadable, ["clipboard.jpeg"], "an image item whose bytes cannot be read is reported, the rest still attach");
  } catch (err) {
    console.error("FAILED: imageFilesFromClipboardAsync");
    throw err;
  }
  passed++;
})();

console.log(`image-attach: ${passed} checks passed`);
