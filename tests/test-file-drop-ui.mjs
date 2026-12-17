#!/usr/bin/env node
// Runtime regression for the file drop's UI side: the `useFileDrop` hook
// (app/use-file-drop.jsx) against a Tauri event stub and a small
// effect-running React stand-in, and the composer's drop handler
// (design/composer.jsx) writing to the tab the drop landed in.
// Run: node tests/test-file-drop-ui.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = file => readFileSync(join(root, "src", file), "utf8");
const load = (win, file) => new Function("window", source(file))(win);
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

let passed = 0;
async function check(label, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`FAILED: ${label}`);
    throw err;
  }
  passed++;
}

/** Enough of React for one hook: state, refs, and effects run after a
 *  render when their deps changed (cleanup first), like React's commit. */
function fakeReact() {
  const slots = [];
  let i = 0;
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((v, k) => !Object.is(v, b[k]));
  let pending = [];
  const React = {
    useState(initial) {
      const k = i++;
      if (!(k in slots)) slots[k] = { value: initial };
      const s = slots[k];
      return [s.value, v => { s.value = typeof v === "function" ? v(s.value) : v; }];
    },
    useRef(initial) {
      const k = i++;
      return (slots[k] ??= { current: initial });
    },
    useEffect(fn, deps) {
      const k = i++;
      const prev = slots[k];
      if (!prev || changed(prev.deps, deps)) pending.push(() => { prev?.cleanup?.(); slots[k] = { deps, cleanup: fn() }; });
    },
  };
  const render = hook => {
    i = 0;
    pending = [];
    const out = hook();
    for (const run of pending) run();
    return out;
  };
  const unmount = () => { for (const s of slots) s?.cleanup?.(); };
  return { React, render, unmount };
}

/** useFileDrop over a Tauri `listen` stub whose registrations resolve only
 *  on `resolveListens()`; `emit` delivers an event to a registered handler. */
function hookHarness() {
  const handlers = new Map();
  const waiting = [];
  const unlistened = [];
  const window = {
    __TAURI__: {
      event: {
        listen: (name, handler) => new Promise(resolve => {
          handlers.set(name, handler);
          waiting.push(() => resolve(() => { unlistened.push(name); handlers.delete(name); }));
        }),
      },
    },
  };
  load(window, "app/file-drop.js");
  const { React, render, unmount } = fakeReact();
  const useFileDrop = runInNewContext(`${source("app/use-file-drop.jsx")}\nuseFileDrop`, { window, React });
  const rects = { length: 1 };
  const rootRef = { current: { getClientRects: () => rects } };
  const drops = [];
  return {
    rects, drops, unlistened, unmount,
    render: (enabled = true) => render(() => useFileDrop(rootRef, enabled, p => drops.push(p))),
    resolveListens: async () => { waiting.splice(0).forEach(go => go()); await flush(); },
    emit: (name, payload) => handlers.get(name)?.({ payload }),
  };
}

await check("useFileDrop: a drop clears the hover and reaches onDrop while the composer is shown", async () => {
  const h = hookHarness();
  h.render();
  await h.resolveListens();
  h.emit("drop://hover", { over: true });
  assert.equal(h.render(), true, "a drag over the window highlights the composer");
  h.emit("drop://files", { paths: ["/a"], skipped: 1 });
  assert.deepEqual(h.drops, [{ paths: ["/a"], skipped: 1 }]);
  assert.equal(h.render(), false, "the drop ends the hover");
});

await check("useFileDrop: hover and drop are ignored while disabled or when the composer has no layout boxes", async () => {
  const h = hookHarness();
  h.render(false);
  await h.resolveListens();
  h.emit("drop://hover", { over: true });
  h.emit("drop://files", { paths: ["/a"], skipped: 0 });
  assert.deepEqual(h.drops, [], "the Settings tab or a modal covers the composer");
  assert.equal(h.render(true), false, "a hover seen while disabled does not light up once enabled");
  h.rects.length = 0;
  h.emit("drop://hover", { over: true });
  h.emit("drop://files", { paths: ["/a"], skipped: 0 });
  assert.deepEqual(h.drops, [], "a full-view panel hides the composer");
  h.rects.length = 1;
  assert.equal(h.render(true), false, "nor does a hover seen while hidden");
});

await check("useFileDrop: unmount unlistens, also when it comes before listen resolves", async () => {
  const early = hookHarness();
  early.render();
  early.unmount();
  early.emit("drop://files", { paths: ["/a"], skipped: 0 });
  assert.deepEqual(early.drops, [], "an event after unmount is ignored");
  await early.resolveListens();
  assert.deepEqual(early.unlistened.sort(), ["drop://files", "drop://hover"], "the late registrations are undone");
  const late = hookHarness();
  late.render();
  await late.resolveListens();
  late.unmount();
  assert.deepEqual(late.unlistened.sort(), ["drop://files", "drop://hover"]);
});

/** The real composer with stubbed children: `drop(payload)` fires the
 *  `onDrop` it hands to useFileDrop; `previews` holds the pending
 *  `loadDropPreview` calls; `drafts()` is its per-tab draft map. */
function composerHarness() {
  const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
  const { code } = Babel.transform(source("design/composer.jsx"), { presets: ["react"] });
  let onDrop;
  const previews = [];
  const window = {
    OMP_BROWSER: { droppedScreenshots: () => 0 },
    OMP_FILE_COMMENTS: { chipLabel: () => "", location: () => "" },
    OMP_I18N: { plural: (n, one, other) => other },
    OMP_KEYMAP: { hintFor: () => "", hintKeyFor: () => "", detectMac: () => false },
    OMP_MENTIONS: { parseMentionQuery: () => null, applyMention: () => null },
    OMP_IMAGES: { IMAGE_LIMIT_DEFAULT: 10 },
    OMP_WIDGETS: { consumePromptInsert: () => ({ kind: "none" }) },
    useActiveRowIntoView: () => {},
    useFileDrop: (_ref, _enabled, handler) => { onDrop = handler; return false; },
    loadDropPreview: path => new Promise(resolve => previews.push({ path, resolve })),
  };
  for (const file of ["app/session-ui.js", "app/slash-commands.js", "app/message-queue.js", "app/file-drop.js"]) load(window, file);
  // Hooks by call order; only the effects a test commits run.
  const slots = [];
  let cursor = 0;
  let effects = [];
  const React = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: init => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
      return [slots[i], v => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef: init => { const i = cursor++; if (!(i in slots)) slots[i] = { current: init }; return slots[i]; },
    useEffect: (fn, deps) => { effects.push({ fn, deps }); },
    useLayoutEffect: () => {},
    useMemo: fn => { cursor++; return fn(); },
    useCallback: fn => { cursor++; return fn; },
  };
  const ctx = { window, React, OMP_TR: s => s, requestAnimationFrame: () => {} };
  for (const [, name] of code.matchAll(/React\.createElement\(([A-Z]\w*)/g)) if (!(name in ctx)) ctx[name] = name;
  runInNewContext(`${code}\nwindow.Composer = Composer;`, ctx);
  const find = (node, pred) => {
    if (Array.isArray(node)) { for (const n of node) { const hit = find(n, pred); if (hit) return hit; } return null; }
    if (!node || typeof node !== "object") return null;
    return pred(node) ? node : find(node.children, pred);
  };
  let sessionIds = ["a", "b"];
  const render = sessionId => {
    cursor = 0;
    effects = [];
    const tree = window.Composer({ sessionId, sessionIds, queue: { steering: [], followUp: [] }, queueSending: [], dictation: {}, onSend: () => {} });
    return { text: find(tree, n => n.type === "textarea").props.value, chips: find(tree, n => n.type === "DropChips").props.rows };
  };
  return {
    render, previews,
    drop: payload => onDrop(payload),
    // A tab closed: the next render's effects on the open tab list commit (the draft map is pruned).
    close: (id, shown) => {
      sessionIds = sessionIds.filter(s => s !== id);
      render(shown);
      for (const { fn, deps } of effects) if (deps?.includes(sessionIds)) fn();
    },
    drafts: () => slots[0],
  };
}

await check("composer: a drop's preview lands in the tab it was dropped in after a tab switch", async () => {
  const h = composerHarness();
  h.render("a");
  h.drop({ paths: ["/x.png"], skipped: 0 });
  assert.equal(h.render("a").text, "@/x.png ");
  assert.deepEqual(h.render("a").chips.map(r => r.kind), ["pending"]);
  assert.equal(h.render("b").text, "", "the other tab's draft is untouched");
  h.previews[0].resolve({ kind: "image", thumb: "data:t" });
  await flush();
  assert.deepEqual(h.render("b").chips, [], "the preview does not land in the tab on screen");
  assert.deepEqual(h.render("a").chips.map(r => [r.kind, r.thumb]), [["image", "data:t"]], "it fills the originating tab's chip");
});

await check("composer: a preview for a tab closed meanwhile does not bring its draft back", async () => {
  const h = composerHarness();
  h.render("a");
  h.drop({ paths: ["/x.png"], skipped: 0 });
  h.render("b");
  h.close("a", "b");
  assert.equal("a" in h.drafts(), false, "closing the tab prunes its draft");
  h.previews[0].resolve({ kind: "image", thumb: "data:t" });
  await flush();
  assert.equal("a" in h.drafts(), false, "the late preview is dropped");
});

console.log(`file-drop-ui: ${passed} checks passed`);
