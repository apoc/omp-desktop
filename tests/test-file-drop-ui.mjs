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
 *  `loadDropPreview` calls; `drafts()` is its per-tab draft map; `type`,
 *  `paste` and `send` work the textarea and the send button, `sent` collects
 *  what `onSend` got, `frames` counts the caret moves it schedules.
 *  `normalizeImage` marks the data it normalized and rejects `data: "BAD"`;
 *  `prepareImage` turns a pasted file into an image named after it. */
function composerHarness({ dropAction, imageLimit } = {}) {
  const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
  const { code } = Babel.transform(source("design/composer.jsx"), { presets: ["react"] });
  let onDrop;
  const previews = [];
  const sent = [];
  const frames = [];
  const window = {
    OMP_BROWSER: { droppedScreenshots: () => 0 },
    OMP_FILE_COMMENTS: { chipLabel: () => "", location: () => "" },
    OMP_I18N: { plural: (n, one, other) => other },
    OMP_KEYMAP: { hintFor: () => "", hintKeyFor: () => "", detectMac: () => false },
    OMP_MENTIONS: { parseMentionQuery: () => null, applyMention: () => null },
    OMP_WIDGETS: { consumePromptInsert: () => ({ kind: "none" }) },
    useActiveRowIntoView: () => {},
    useFileDrop: (_ref, _enabled, handler) => { onDrop = handler; return false; },
    loadDropPreview: (path, attach) => new Promise(resolve => previews.push({ path, attach, resolve })),
  };
  for (const file of ["app/session-ui.js", "app/slash-commands.js", "app/message-queue.js", "app/file-drop.js", "app/image-attach.js"]) load(window, file);
  window.OMP_IMAGES.normalizeImage = async img => {
    if (img.data === "BAD") throw new Error("not a decodable image");
    return { ...img, data: `normalized:${img.data}` };
  };
  window.OMP_IMAGES.prepareImage = async file => ({ type: "image", mimeType: "image/png", data: `pasted:${file.name}` });
  // Hooks by call order; only the effects a test commits run.
  const slots = [];
  let cursor = 0;
  let effects = [];
  let layouts = [];
  const textarea = {
    value: "", selectionStart: 0, selectionEnd: 0,
    addEventListener(type, fn) { this[type] = fn; },
    removeEventListener(type) { delete this[type]; },
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
  };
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
    useLayoutEffect: (fn, deps) => {
      const i = cursor++;
      const prev = slots[i];
      if (prev && deps.every((dep, j) => Object.is(dep, prev.deps[j]))) return;
      layouts.push(() => {
        prev?.cleanup?.();
        slots[i] = { deps, cleanup: fn() };
      });
    },
    useMemo: fn => { cursor++; return fn(); },
    useCallback: fn => { cursor++; return fn; },
  };
  const document = { activeElement: textarea };
  const ctx = { window, document, React, OMP_TR: s => s, requestAnimationFrame: fn => frames.push(fn) };
  for (const [, name] of code.matchAll(/React\.createElement\(([A-Z]\w*)/g)) if (!(name in ctx)) ctx[name] = name;
  runInNewContext(`${code}\nwindow.Composer = Composer;`, ctx);
  const find = (node, pred) => {
    if (Array.isArray(node)) { for (const n of node) { const hit = find(n, pred); if (hit) return hit; } return null; }
    if (!node || typeof node !== "object") return null;
    return pred(node) ? node : find(node.children, pred);
  };
  let sessionIds = ["a", "b"];
  const render = (sessionId, props) => {
    cursor = 0;
    effects = [];
    layouts = [];
    const tree = window.Composer({ sessionId, sessionIds, queue: { steering: [], followUp: [] }, queueSending: [], dictation: {}, dropAction, imageLimit, onSend: (text, images) => sent.push({ text, images }), ...props });
    const field = find(tree, n => n.type === "textarea").props;
    field.ref.current = textarea;
    if (textarea.value !== field.value) {
      textarea.value = field.value;
      textarea.setSelectionRange(field.value.length, field.value.length);
    }
    for (const layout of layouts) layout();
    return { tree, text: field.value, chips: find(tree, n => n.type === "DropChips").props.rows };
  };
  return {
    render, previews, sent, frames,
    textarea, document,
    removeChip: (id, token) => find(render(id).tree, n => n.type === "DropChips").props.onRemove(token),
    dictate: (id, target, text) => {
      const items = [{ sessionId: target, captureId: target, text }];
      render(id, { dictationCompleted: items, onAckDictation() {} });
      effects.find(({ deps }) => deps?.includes(items)).fn();
    },
    key: (sessionId, key, modifiers) => {
      let prevented = false;
      find(render(sessionId).tree, n => n.type === "textarea").props.onKeyDown({
        key, ...modifiers, preventDefault() { prevented = true; },
      });
      assert.ok(prevented);
      return render(sessionId).text;
    },
    drop: payload => onDrop(payload),
    type: (sessionId, value, timeStamp, inputType = "insertText", start = value.length, end = value.length) => {
      const field = find(render(sessionId).tree, n => n.type === "textarea").props;
      if (timeStamp !== undefined) textarea.beforeinput({ inputType });
      textarea.value = value;
      textarea.setSelectionRange(start, end);
      field.onChange({ target: textarea, timeStamp, nativeEvent: { inputType } });
      field.onSelect({ target: textarea });
    },
    composition: (id, phase) => find(render(id).tree, n => n.type === "textarea").props[`onComposition${phase}`](),
    select: (id, offset) => {
      const field = find(render(id).tree, n => n.type === "textarea").props;
      textarea.setSelectionRange(offset, offset);
      field.onSelect({ target: textarea });
    },
    paste: (sessionId, names, text = "") => {
      const files = names.map(name => ({ name, type: "image/png" }));
      find(render(sessionId).tree, n => n.type === "textarea").props.onPaste({
        clipboardData: { items: files.map(f => ({ kind: "file", type: f.type, getAsFile: () => f })), files, types: ["Files"], getData: () => text },
        preventDefault() {},
      });
    },
    send: sessionId => find(render(sessionId).tree, n => n.type === "button" && n.props.className?.startsWith("btn primary")).props.onClick(),
    // A tab closed: the next render's effects on the open tab list commit (the draft map is pruned).
    close: (id, shown) => {
      sessionIds = sessionIds.filter(s => s !== id);
      render(shown);
      for (const { fn, deps } of effects) if (deps?.includes(sessionIds)) fn();
    },
    drafts: () => slots[0],
  };
}

await check("composer: undo and redo are per tab and stop at a send or divergent edit", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "first");
  h.type("b", "other");
  h.render("a");
  h.drop({ paths: ["/x.png"], skipped: 0 });
  const dropped = h.render("a").text;
  assert.equal(h.key("a", "z", ctrl), "first");
  assert.equal(h.key("b", "z", { metaKey: true }), "");
  assert.equal(h.key("a", "y", ctrl), dropped);
  assert.equal(h.key("b", "Z", { metaKey: true, shiftKey: true }), "other");
  assert.equal(h.key("a", "z", ctrl), "first");
  h.type("a", "new");
  assert.equal(h.key("a", "Z", { ...ctrl, shiftKey: true }), "new");
  h.send("a");
  assert.equal(h.key("a", "z", ctrl), "");
});

await check("composer: moving the caret away and back starts a new typing group", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "a", 0);
  h.type("a", "ab", 50);
  h.select("a", 0);
  h.select("a", 2);
  h.type("a", "abc", 100);
  assert.equal(h.key("a", "z", ctrl), "ab");
  assert.equal(h.key("a", "z", ctrl), "", "uninterrupted typing still groups");
});

await check("composer: consecutive IME compositions undo and redo without provisional text", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.composition("a", "Start");
  h.type("a", "ni", 0, "insertCompositionText", 0);
  h.type("a", "你", 1500, "insertCompositionText");
  h.composition("a", "End");
  h.composition("a", "Start");
  h.type("a", "你hao", 1550, "insertCompositionText", 1);
  h.type("a", "你好", 1600, "insertFromComposition");
  h.composition("a", "End");
  h.type("a", "你好!", 1650);
  assert.equal(h.key("a", "z", ctrl), "你好");
  assert.equal(h.key("a", "z", ctrl), "你");
  assert.equal(h.key("a", "z", ctrl), "");
  assert.equal(h.key("a", "y", ctrl), "你");
  assert.equal(h.key("a", "y", ctrl), "你好");
  assert.equal(h.key("a", "y", ctrl), "你好!");
});

await check("composer: canceling an IME composition preserves undo and redo", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "ab");
  h.type("a", "abc");
  assert.equal(h.key("a", "z", ctrl), "ab");
  h.composition("a", "Start");
  h.type("a", "abx", 0, "insertCompositionText");
  h.type("a", "ab", 50, "insertCompositionText");
  h.composition("a", "End");
  assert.equal(h.key("a", "y", ctrl), "abc");
  assert.equal(h.key("a", "z", ctrl), "ab");
  assert.equal(h.key("a", "z", ctrl), "", "no empty undo step");
});

await check("composer: continuous backward and forward deletions group into one undo step", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "abcd");
  h.type("a", "abc", 0, "deleteContentBackward", 3, 3);
  h.type("a", "ab", 50, "deleteContentBackward", 2, 2);
  assert.equal(h.key("a", "z", ctrl), "abcd");

  h.textarea.setSelectionRange(1, 1);
  h.type("a", "acd", 100, "deleteContentForward", 1, 1);
  h.type("a", "ad", 150, "deleteContentForward", 1, 1);
  assert.equal(h.key("a", "z", ctrl), "abcd");
});

await check("composer: mid-text typing groups at consecutive carets and splits on caret jump", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "abc");
  h.textarea.setSelectionRange(1, 1);
  h.type("a", "aXbc", 0, "insertText", 2, 2);
  h.type("a", "aXYbc", 50, "insertText", 3, 3);
  h.textarea.setSelectionRange(5, 5);
  h.type("a", "aXYbcZ", 100, "insertText", 6, 6);
  assert.equal(h.key("a", "z", ctrl), "aXYbc", "caret jump without select splits the group");
  assert.equal(h.key("a", "z", ctrl), "abc", "consecutive mid-text inserts stay grouped");
});

await check("composer: WebKit IME commit over a selection undoes as one step restoring text and selection", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.type("a", "abc");
  h.textarea.setSelectionRange(1, 2);
  h.composition("a", "Start");
  h.type("a", "axc", 0, "insertCompositionText", 2, 2);
  h.type("a", "ac", 50, "deleteCompositionText", 1, 1);
  h.type("a", "aYc", 51, "insertFromComposition", 2, 2);
  h.composition("a", "End");
  assert.equal(h.key("a", "z", ctrl), "abc");
  assert.deepEqual([h.textarea.selectionStart, h.textarea.selectionEnd], [1, 2]);
  assert.equal(h.key("a", "z", ctrl), "");
});

await check("composer: preedit-less IME commit after a composition undoes as its own step", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.composition("a", "Start");
  h.type("a", "ni", 0, "insertCompositionText", 2, 2);
  h.type("a", "", 10, "deleteCompositionText", 0, 0);
  h.type("a", "你", 11, "insertFromComposition", 1, 1);
  h.composition("a", "End");
  h.select("a", 0);
  h.select("a", 1);
  h.type("a", "你……", 60000, "insertFromComposition", 3, 3);
  h.composition("a", "End");
  assert.equal(h.key("a", "z", ctrl), "你");
  assert.equal(h.key("a", "z", ctrl), "");
});

await check("composer: non-Latin Ctrl+Z and Ctrl+Y use physical key codes while ASCII layouts keep e.key", () => {
  const h = composerHarness();
  h.type("a", "first");
  h.type("a", "second");
  assert.equal(h.key("a", "я", { ctrlKey: true, code: "KeyZ" }), "first");
  assert.equal(h.key("a", "н", { ctrlKey: true, code: "KeyY" }), "second");
  assert.equal(h.key("a", "z", { ctrlKey: true, code: "KeyY" }), "first", "ASCII e.key wins on QWERTZ");
});

await check("composer: switching between tabs with identical text resets selection only when focused", () => {
  const h = composerHarness();
  const selection = () => [h.textarea.selectionStart, h.textarea.selectionEnd];
  h.type("a", "same");
  h.type("b", "same");
  h.render("a");
  h.textarea.setSelectionRange(1, 3);
  h.document.activeElement = h.textarea;
  h.render("b");
  assert.deepEqual(selection(), [4, 4], "focused composer resets leftover selection to end");

  let calls = 0;
  const origSetSelectionRange = h.textarea.setSelectionRange.bind(h.textarea);
  h.textarea.setSelectionRange = (...args) => { calls++; origSetSelectionRange(...args); };
  h.render("a");
  assert.equal(calls, 0, "focused composer skips setSelectionRange when caret is already at end");

  origSetSelectionRange(1, 3);
  h.document.activeElement = {};
  h.render("b");
  assert.equal(calls, 0, "unfocused composer does not call setSelectionRange on tab switch");
  assert.deepEqual(selection(), [1, 3]);
});

await check("composer: a paste that binds a literal placeholder is undoable and clears redo", () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  const token = "[paste #1 +6 lines]";
  const raw = "one\ntwo\nthree\nfour\nfive\nsix";
  h.type("a", token);
  h.type("a", token + "!");
  h.key("a", "z", ctrl);
  h.textarea.setSelectionRange(0, token.length);
  h.paste("a", [], raw);
  assert.equal(h.key("a", "y", ctrl), token, "the old redo is gone");
  assert.equal(h.key("a", "z", ctrl), token);
  h.send("a");
  assert.equal(h.sent[0].text, token, "undo restores the literal text");

  h.type("a", token);
  h.textarea.setSelectionRange(0, token.length);
  h.paste("a", [], raw);
  h.key("a", "z", ctrl);
  h.key("a", "y", ctrl);
  h.send("a");
  assert.equal(h.sent[1].text, raw, "redo restores the paste payload");
});

await check("composer: dropped previews expire when their last history entry is discarded", async () => {
  const h = composerHarness();
  const ctrl = { ctrlKey: true };
  h.render("a");
  h.drop({ paths: ["/a.png"], skipped: 0 });
  assert.equal(h.key("a", "z", ctrl), "");
  h.previews[0].resolve({ kind: "image", thumb: "data:a" });
  await flush();
  assert.equal(h.key("a", "y", ctrl), "@/a.png ");
  assert.equal(h.render("a").chips[0].thumb, "data:a", "redo retains the preview");
  h.key("a", "z", ctrl);
  h.type("a", "new");
  assert.equal(h.drafts().a.dropped["@/a.png"], undefined, "a divergent edit discards the redo-only preview");

  h.drop({ paths: ["/b.png", "/c.png"], skipped: 0 });
  h.removeChip("a", "@/b.png");
  const text = h.render("a").text;
  for (let i = 0; i < 99; i++) h.type("a", text + i);
  assert.ok(h.drafts().a.dropped["@/b.png"], "undo still reaches the removed mention");
  h.type("a", text + "99");
  assert.equal(h.drafts().a.dropped["@/b.png"], undefined);
  assert.equal(h.render("a").chips[0].token, "@/c.png", "current mentions keep their preview entry");
});

await check("composer: undo restores a removed chip with the preview that arrived while hidden", async () => {
  const h = composerHarness();
  const ctrlKey = true;
  h.render("a");
  h.drop({ paths: ["/x.png"], skipped: 0 });
  h.removeChip("a", "@/x.png");
  assert.equal(h.render("a").text, "");
  assert.equal(h.render("a").chips.length, 0);
  h.previews[0].resolve({ kind: "image", thumb: "data:t" });
  await flush();
  assert.equal(h.key("a", "z", { ctrlKey }), "@/x.png ");
  assert.equal(h.render("a").chips[0].thumb, "data:t");
  assert.equal(h.key("a", "y", { ctrlKey }), "");
  assert.equal(h.render("a").chips.length, 0);
});

await check("composer: undo of a drop or dictation restores the active selection only once", () => {
  const h = composerHarness();
  const ctrlKey = true;
  const selection = () => [h.textarea.selectionStart, h.textarea.selectionEnd];
  h.type("a", "abcdef");
  h.type("b", "other");
  h.render("a");
  h.textarea.setSelectionRange(1, 3);
  h.drop({ paths: ["/x.txt"], skipped: 0 });
  assert.equal(h.key("a", "z", { ctrlKey }), "abcdef");
  assert.deepEqual(selection(), [1, 3]);
  h.textarea.setSelectionRange(6, 6);
  h.render("b");
  h.render("a");
  assert.deepEqual(selection(), [6, 6], "returning to the tab must not reselect text");

  h.textarea.setSelectionRange(2, 4);
  h.dictate("a", "a", "spoken");
  assert.equal(h.render("a").text, "abcdef spoken");
  assert.equal(h.key("a", "z", { ctrlKey }), "abcdef");
  assert.deepEqual(selection(), [2, 4]);

  h.dictate("a", "b", "spoken");
  assert.equal(h.render("b").text, "other spoken");
  assert.equal(h.key("b", "z", { ctrlKey }), "other");
  assert.deepEqual(selection(), [5, 5], "a background edit must not use the active tab's selection");
});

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

const png = data => ({ type: "image", mimeType: "image/png", data });

await check("composer, attach mode: a dropped image is attached like a paste, other kinds are mentioned, nothing is lost", async () => {
  const h = composerHarness({ dropAction: "attach", imageLimit: 2 });
  h.render("a");
  h.drop({ paths: ["/x.png", "/n.txt", "/bad.png", "/z.png"], skipped: 0 });
  assert.deepEqual(h.previews.map(p => p.attach), [true, true, true, true], "the previews carry the image data");
  assert.equal(h.render("a").text, "", "nothing is mentioned before the previews are back");
  h.previews[0].resolve({ kind: "image", thumb: null, image: png("X") });
  h.previews[1].resolve({ kind: "file", thumb: null });
  h.previews[2].resolve({ kind: "image", thumb: null, image: png("BAD") });
  h.previews[3].resolve({ kind: "image", thumb: null, image: png("Z") });
  await flush();
  const shown = h.render("a");
  assert.equal(shown.text, "@/n.txt ", "only the non-image is mentioned");
  assert.deepEqual(shown.chips.map(r => [r.name, r.kind]), [["n.txt", "file"]]);
  const a = h.drafts().a;
  assert.deepEqual(a.attachments.map(x => [x.name, x.image.data]), [["x.png", "normalized:X"]], "the image goes through normalizeImage");
  assert.equal(a.pendingImages, 0);
  assert.deepEqual([a.attachNote.overCap, a.attachNote.unreadable], [["z.png"], ["bad.png"]], "over the limit and unreadable are named");
});

await check("composer, attach mode: a send waits for a drop still resolving", async () => {
  const h = composerHarness({ dropAction: "attach" });
  h.type("a", "look");
  h.drop({ paths: ["/x.png"], skipped: 0 });
  h.send("a");
  assert.deepEqual(h.sent, [], "Enter before the image is routed does not send without it");
  h.previews[0].resolve({ kind: "image", thumb: null, image: png("X") });
  await flush();
  h.send("a");
  assert.deepEqual(h.sent.map(s => [s.text, s.images.map(i => i.data)]), [["look", ["normalized:X"]]]);
});

await check("composer, attach mode: a dropped image lands in the tab it was dropped in, never in a closed one", async () => {
  const h = composerHarness({ dropAction: "attach" });
  h.render("a");
  h.drop({ paths: ["/x.png", "/y.png"], skipped: 0 });
  h.render("b");
  h.previews[0].resolve({ kind: "image", thumb: null, image: png("X") });
  await flush();
  h.render("b");
  assert.deepEqual([h.drafts().a.resolvingDrops, h.drafts().a.pendingImages], [1, 0], "the drop counts as resolving, holding no image slot");
  const caretMoves = h.frames.length;
  h.previews[1].resolve({ kind: "file", thumb: null });
  await flush();
  assert.equal(h.frames.length, caretMoves, "routing a drop into a tab not on screen leaves the focus alone");
  assert.equal(h.drafts().b?.attachments?.length ?? 0, 0, "the tab on screen gets nothing");
  assert.deepEqual(h.drafts().a.attachments.map(x => x.name), ["x.png"]);
  assert.equal(h.render("a").text, "@/y.png ");
  const closed = composerHarness({ dropAction: "attach" });
  closed.render("a");
  closed.drop({ paths: ["/x.png"], skipped: 0 });
  closed.render("b");
  closed.close("a", "b");
  closed.previews[0].resolve({ kind: "image", thumb: null, image: png("X") });
  await flush();
  assert.equal("a" in closed.drafts(), false, "a tab closed meanwhile is not brought back");
});

await check("composer, attach mode: the caret moves to the end once a drop into the tab on screen is routed", async () => {
  const h = composerHarness({ dropAction: "attach" });
  h.render("a");
  h.drop({ paths: ["/n.txt"], skipped: 0 });
  const caretMoves = h.frames.length;
  h.previews[0].resolve({ kind: "file", thumb: null });
  await flush();
  assert.equal(h.frames.length, caretMoves + 1);
});

await check("composer, attach mode: a drop with nothing to fetch keeps its could-not-be-mentioned note", async () => {
  const h = composerHarness({ dropAction: "attach" });
  h.render("a");
  h.drop({ paths: [], skipped: 1 });
  h.render("a");
  await flush();
  const a = h.drafts().a;
  assert.deepEqual(a.attachNote?.unmentioned, [""], "the skipped path is still reported");
  assert.equal(a.resolvingDrops, 0);
});

await check("composer, attach mode: a clean drop clears an older image note, as a clean paste does", async () => {
  const h = composerHarness({ dropAction: "attach", imageLimit: 1 });
  h.paste("a", ["1.png", "2.png"]);
  await flush();
  assert.deepEqual(h.drafts().a.attachNote.overCap, ["2.png"]);
  h.render("a");
  h.drop({ paths: ["/n.txt"], skipped: 0 });
  h.previews[0].resolve({ kind: "file", thumb: null });
  await flush();
  assert.equal(h.drafts().a.attachNote, null);
});

await check("composer, attach mode: a paste during a drop of text files is not refused for slots the drop does not need", async () => {
  const h = composerHarness({ dropAction: "attach", imageLimit: 1 });
  h.render("a");
  h.drop({ paths: ["/n.txt", "/m.txt"], skipped: 0 });
  h.paste("a", ["p.png"]);
  await flush();
  const a = h.drafts().a;
  assert.deepEqual(a.attachments.map(x => x.name), ["p.png"]);
  assert.equal(a.attachNote, null);
  h.previews.forEach(p => p.resolve({ kind: "file", thumb: null }));
  await flush();
  assert.equal(h.render("a").text, "@/n.txt @/m.txt ");
});

await check("composer, attach mode: a path no mention can carry is fetched too; its image attaches, anything else is reported", async () => {
  const h = composerHarness({ dropAction: "attach" });
  h.render("a");
  const odd = `/q "1" '2'.png`;
  h.drop({ paths: [odd, "S:\\pic.png", `/r "1" '2'.txt`], skipped: 0 });
  assert.deepEqual(h.previews.map(p => p.path), [odd, "S:\\pic.png", `/r "1" '2'.txt`]);
  h.previews[0].resolve({ kind: "image", thumb: null, image: png("Q") });
  h.previews[1].resolve({ kind: "image", thumb: null, image: png("S") });
  h.previews[2].resolve({ kind: "file", thumb: null });
  await flush();
  const a = h.drafts().a;
  assert.deepEqual(a.attachments.map(x => x.name), [`q "1" '2'.png`, "pic.png"]);
  assert.deepEqual(a.attachNote?.unmentioned, [`r "1" '2'.txt`]);
  assert.equal(h.render("a").text, "");
});

console.log(`file-drop-ui: ${passed} checks passed`);
