#!/usr/bin/env node
// Regression script for src/app/scroll-pin.js — the chat "stick to bottom"
// state machine behind issue #20 (chat force-scrolled on every streamed
// update, no way to read history mid-run).
// Run: node tests/test-scroll-pin.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root  = join(dirname(fileURLToPath(import.meta.url)), "..");
const src   = readFileSync(join(root, "src/app/scroll-pin.js"), "utf8");
const win   = {};
// eslint-disable-next-line no-new-func
new Function("window", src)(win);
const P = win.OMP_SCROLL_PIN;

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

// ── nextPinned ───────────────────────────────────────────────────────────

check("scrolling up away from bottom unpins immediately (the reported bug)", () => {
  // At bottom: scrollHeight 1000, clientHeight 400 -> scrollTop 600.
  // User scrolls up a little to read history.
  const pinned = P.nextPinned(true, 600, { scrollTop: 550, scrollHeight: 1000, clientHeight: 400 });
  assert.equal(pinned, false);
});

check("scrollTop clamp after content shrinks above (trim) keeps pinned state", () => {
  // Still effectively at bottom (dist=0) even though scrollTop decreased
  // because scrollHeight shrank — not a user scroll-up.
  const pinned = P.nextPinned(true, 700, { scrollTop: 600, scrollHeight: 1000, clientHeight: 400 });
  assert.equal(pinned, true);
});

check("scrolling back down near bottom re-pins", () => {
  const pinned = P.nextPinned(false, 500, { scrollTop: 590, scrollHeight: 1000, clientHeight: 400 });
  assert.equal(pinned, true);
});

check("scrolling down but still far from bottom stays unpinned", () => {
  const pinned = P.nextPinned(false, 100, { scrollTop: 200, scrollHeight: 2000, clientHeight: 400 });
  assert.equal(pinned, false);
});

check("once unpinned, streaming growth (scrollTop unchanged) never re-pins", () => {
  // Simulates the effect re-running on every streamed token with an
  // unmoved scrollTop but a growing scrollHeight below the fold.
  let pinned = false;
  for (let h = 1000; h <= 1400; h += 100) {
    pinned = P.nextPinned(pinned, 300, { scrollTop: 300, scrollHeight: h, clientHeight: 400 });
  }
  assert.equal(pinned, false);
});

check("staying pinned at the very bottom through growth remains pinned", () => {
  let top = 600;
  let pinned = true;
  for (let h = 1000; h <= 1400; h += 100) {
    const newTop = h - 400; // caller sets scrollTop = scrollHeight after auto-scroll
    pinned = P.nextPinned(pinned, top, { scrollTop: newTop, scrollHeight: h, clientHeight: 400 });
    top = newTop;
  }
  assert.equal(pinned, true);
});

// ── shouldRepin ────────────────────────────────────────────────────────────

check("shouldRepin: new user message re-pins", () => {
  const messages = [{ kind: "assistant", _id: 1 }, { kind: "user", _id: 2 }];
  assert.equal(P.shouldRepin(1, messages), true);
});

check("shouldRepin: unrelated update (same tail id) does not re-pin", () => {
  const messages = [{ kind: "assistant", _id: 1 }, { kind: "user", _id: 2 }];
  assert.equal(P.shouldRepin(2, messages), false);
});

check("shouldRepin: streaming assistant tail does not re-pin", () => {
  const messages = [{ kind: "user", _id: 1 }, { kind: "assistant", _id: 2, streaming: true }];
  assert.equal(P.shouldRepin(1, messages), false);
});

check("shouldRepin: a delivered steer/follow-up (echo) does not pull a reader down", () => {
  const messages = [{ kind: "assistant", _id: 1 }, { kind: "user", _id: 2, echo: true }];
  assert.equal(P.shouldRepin(1, messages), false);
});

check("shouldRepin: transcript reset to empty re-pins (/new, profile switch)", () => {
  assert.equal(P.shouldRepin(1, []), true);
});

// ── afterOutput (followOutput tweak, #37) ─────────────────────────────────

const far  = { scrollTop: 0,   scrollHeight: 2000, clientHeight: 500 };
const near = { scrollTop: 1490, scrollHeight: 2000, clientHeight: 500 };

check("afterOutput: follow on keeps a pinned view on the newest line", () => {
  assert.deepEqual(P.afterOutput({ pinned: true, follow: true, repin: false }, far), { pinned: true, stick: true });
});

check("afterOutput: follow on leaves an unpinned reader alone", () => {
  assert.deepEqual(P.afterOutput({ pinned: false, follow: true, repin: false }, far), { pinned: false, stick: false });
});

check("afterOutput: follow off never scrolls; output past the bottom unpins (Jump to latest shows)", () => {
  assert.deepEqual(P.afterOutput({ pinned: true, follow: false, repin: false }, far), { pinned: false, stick: false });
});

check("afterOutput: follow off, output still within the slack keeps the pinned state", () => {
  assert.deepEqual(P.afterOutput({ pinned: true, follow: false, repin: false }, near), { pinned: true, stick: false });
});

check("afterOutput: a repin (own prompt, reset, first render) scrolls to the latest either way", () => {
  for (const follow of [true, false]) {
    for (const pinned of [true, false]) {
      assert.deepEqual(P.afterOutput({ pinned, follow, repin: true }, far), { pinned: true, stick: true });
    }
  }
});

// ── ChatView late-media scroll pinning (D6) ──────────────────────────────

const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
const chatViewJSX = Babel.transform(
  readFileSync(join(root, "src/design/chat/chat-view.jsx"), "utf8"),
  { presets: ["react"] },
).code;

function mountChatView(initialProps = {}) {
  const hooks = [];
  let slot = 0;
  const pendingEffects = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    memo: (c) => c,
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => {
      const i = slot++;
      if (!hooks[i]) hooks[i] = { value: typeof init === "function" ? init() : init };
      return [hooks[i].value, (next) => { hooks[i].value = typeof next === "function" ? next(hooks[i].value) : next; }];
    },
    useRef: (init) => {
      const i = slot++;
      if (!hooks[i]) hooks[i] = { value: { current: init } };
      return hooks[i].value;
    },
    useMemo: (fn, deps) => {
      const i = slot++;
      if (!hooks[i] || !sameDeps(hooks[i].deps, deps)) hooks[i] = { deps, value: fn() };
      return hooks[i].value;
    },
    useEffect: (fn, deps) => {
      const i = slot++;
      if (!hooks[i] || !deps || !sameDeps(hooks[i].deps, deps)) {
        hooks[i] = { deps, cleanup: hooks[i]?.cleanup };
        pendingEffects.push({ i, fn });
      }
    },
  };

  let scrollTop = 0;
  const scrollEl = {
    scrollHeight: 1000,
    clientHeight: 400,
    get scrollTop() { return scrollTop; },
    set scrollTop(v) { scrollTop = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
  };
  const listeners = new Map();
  const padEl = {
    addEventListener(type, fn, capture) {
      assert.equal(capture, true, `expected capture listener for ${type}`);
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn, capture) {
      assert.equal(capture, true, `expected capture removal for ${type}`);
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, target) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn({ target });
    },
  };

  const observers = [];
  class ResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = new Set();
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) { this.observed.add(el); }
    disconnect() { this.disconnected = true; this.observed.clear(); }
    fire(target) {
      if (this.observed.has(target)) this.cb([{ target }]);
    }
  }

  const noop = () => null;
  const sandbox = {
    React,
    ResizeObserver,
    OMP_TR: (s) => s,
    OMP_SCROLL_PIN: P,
    OMP_COLLAPSE: { collapseStates: () => ({}), PREVIEW_LINES: 8 },
    OMP_TURN_STATUS: { isHidden: () => false },
    OMP_OLDER_HISTORY: { showRow: () => false },
    UserBubble: noop, ToolCard: noop, AssistantBubble: noop, AskBubble: noop,
    RetryRow: noop, GoalRow: noop, ApprovalRow: noop, EarlierHistoryRow: noop,
    Icon: noop, TOOL_META: { job: { color: "", icon: "", label: "" } },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(chatViewJSX, sandbox);

  let props = {
    messages: [{ kind: "assistant", _id: 1 }],
    foldModes: { thinking: "off", tool: "off" },
    followOutput: true,
    ...initialProps,
  };
  let tree;
  const render = (nextProps) => {
    if (nextProps) props = { ...props, ...nextProps };
    slot = 0;
    tree = sandbox.ChatView(props);
    const scrollNode = tree.children[0];
    const padNode = scrollNode.children[0];
    scrollNode.props.ref.current = scrollEl;
    padNode.props.ref.current = padEl;
    while (pendingEffects.length) {
      const { i, fn } = pendingEffects.shift();
      hooks[i].cleanup?.();
      hooks[i].cleanup = fn();
    }
    return tree;
  };
  render();
  return {
    render,
    scrollEl,
    padEl,
    listeners,
    get ro() { return observers[0]; },
    showJump: () => !!render().children[1],
    scrollTo: (top) => {
      scrollEl.scrollTop = top;
      tree.children[0].props.onScroll();
    },
    unmount: () => {
      for (const h of hooks) if (typeof h?.cleanup === "function") h.cleanup();
    },
  };
}

check("ChatView: ResizeObserver observes only .chat-scroll; .chat-pad resize does not scroll", () => {
  const cv = mountChatView();
  assert.deepEqual([...cv.ro.observed], [cv.scrollEl]);
  // Initial render pinned at bottom (1000 - 400 = 600).
  assert.equal(cv.scrollEl.scrollTop, 600);
  // Expanding a <details> or tool card grows .chat-pad without a media load.
  cv.scrollEl.scrollHeight = 1400;
  cv.ro.fire(cv.padEl);
  assert.equal(cv.scrollEl.scrollTop, 600);
  // A viewport (.chat-scroll) resize while pinned still sticks to bottom.
  cv.scrollEl.clientHeight = 300;
  cv.ro.fire(cv.scrollEl);
  assert.equal(cv.scrollEl.scrollTop, 1100);
});

check("ChatView: IMG load and error on .chat-pad stick when pinned with followOutput=true", () => {
  const cv = mountChatView({ followOutput: true });
  assert.equal(cv.scrollEl.scrollTop, 600);
  // Late image/SVG decode grows scrollHeight and fires capture load on .chat-pad.
  cv.scrollEl.scrollHeight = 1300;
  cv.padEl.dispatch("load", { tagName: "IMG" });
  assert.equal(cv.scrollEl.scrollTop, 900);
  assert.equal(cv.showJump(), false);
  // Broken SVG decode fires capture error after onErrorCapture opens <details>.
  cv.scrollEl.scrollHeight = 1600;
  cv.padEl.dispatch("error", { tagName: "IMG" });
  assert.equal(cv.scrollEl.scrollTop, 1200);
  assert.equal(cv.showJump(), false);
});

check("ChatView: followOutput=false does not scroll on IMG load/error and unpins", () => {
  for (const type of ["load", "error"]) {
    const cv = mountChatView({ followOutput: false });
    assert.equal(cv.scrollEl.scrollTop, 600);
    cv.scrollEl.scrollHeight = 1300;
    cv.padEl.dispatch(type, { tagName: "IMG" });
    assert.equal(cv.scrollEl.scrollTop, 600);
    assert.equal(cv.showJump(), true);
  }
});

check("ChatView: unpinned view never moves on IMG load, IMG error, or viewport resize", () => {
  const cv = mountChatView({ followOutput: true });
  cv.scrollTo(100);
  assert.equal(cv.showJump(), true);
  cv.scrollEl.scrollHeight = 1500;
  cv.padEl.dispatch("load", { tagName: "IMG" });
  cv.padEl.dispatch("error", { tagName: "IMG" });
  cv.ro.fire(cv.scrollEl);
  assert.equal(cv.scrollEl.scrollTop, 100);
});

check("ChatView: non-IMG load/error targets on .chat-pad are ignored", () => {
  const cv = mountChatView({ followOutput: true });
  assert.equal(cv.scrollEl.scrollTop, 600);
  cv.scrollEl.scrollHeight = 1300;
  cv.padEl.dispatch("load", { tagName: "DIV" });
  cv.padEl.dispatch("error", {});
  cv.padEl.dispatch("load", null);
  assert.equal(cv.scrollEl.scrollTop, 600);
});

check("ChatView: unmount disconnects ResizeObserver and removes load/error capture listeners", () => {
  const cv = mountChatView();
  assert.equal(cv.listeners.get("load")?.size, 1);
  assert.equal(cv.listeners.get("error")?.size, 1);
  cv.unmount();
  assert.equal(cv.ro.disconnected, true);
  assert.equal(cv.listeners.get("load")?.size, 0);
  assert.equal(cv.listeners.get("error")?.size, 0);
});

console.log(`scroll-pin: ${passed} checks passed`);
