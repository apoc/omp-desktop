#!/usr/bin/env node
// Regression script for src/design/panels.jsx — PlanKanban Escape dismissal
// against the real window keymap (src/app/use-keymap.jsx), the running-state
// Close footer action, and the 1-2 column width.
// Run: node tests/test-plan-kanban.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
const compile = rel => Babel.transform(readFileSync(join(root, rel), "utf8"), { presets: ["react"] }).code;
const panelsCode = compile("src/design/panels.jsx");
const keymapCode = compile("src/app/use-keymap.jsx");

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

// keydown listeners of `document` and `window` (bubble and capture); `press`
// delivers one event in DOM order: window capture → document → window bubble.
function makeDom() {
  const target = () => {
    const sets = { bubble: new Set(), capture: new Set() };
    const phase = opts => (opts === true || opts?.capture ? sets.capture : sets.bubble);
    return {
      sets,
      addEventListener(type, fn, opts) { if (type === "keydown") phase(opts).add(fn); },
      removeEventListener(type, fn, opts) { if (type === "keydown") phase(opts).delete(fn); },
    };
  };
  const doc = target();
  const win = target();
  const press = (init = {}) => {
    const ev = {
      key: "Escape", isComposing: false, repeat: false, target: {}, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...init,
    };
    for (const fn of [...win.sets.capture, ...doc.sets.bubble, ...win.sets.bubble]) fn(ev);
    return ev;
  };
  return { doc, win, press };
}

// One component instance: hooks by call order; effects re-run on each render.
function makeReact() {
  let slots = [];
  let i = 0;
  const React = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useRef(init) { const s = i++; return (slots[s] ??= { current: init }); },
    useEffect(fn) {
      const s = i++;
      slots[s]?.cleanup?.();
      const ret = fn();
      slots[s] = { cleanup: typeof ret === "function" ? ret : null };
    },
  };
  return {
    React,
    render(fn) { i = 0; return fn(); },
    unmount() { for (const s of slots) s?.cleanup?.(); slots = []; },
  };
}

function setup() {
  const dom = makeDom();
  const win = {
    ...dom.win,
    Icon: "Icon",
    TOOL_META: {},
    useModalFocus: () => {},
    OMP_KEYMAP: {
      chordFromEvent: () => "escape",
      lookup: () => "app.interrupt",
      isTypingTarget: () => false,
      allowedInInput: () => true,
    },
  };
  const interrupts = { count: 0 };

  // The window keymap mounts with App, before any kanban opens.
  const km = makeReact();
  runInNewContext(keymapCode, { window: win, document: dom.doc, React: km.React });
  const handlersRef = { current: { "app.interrupt": () => { interrupts.count++; } } };
  km.render(() => win.useKeymapDispatch(handlersRef));

  const mountKanban = (props) => {
    const r = makeReact();
    runInNewContext(panelsCode, { window: win, document: dom.doc, React: r.React, OMP_TR: s => s });
    const render = p => r.render(() => win.PlanKanban(p));
    return { tree: render(props), render, unmount: r.unmount };
  };
  return { ...dom, interrupts, mountKanban };
}

function findAll(tree, match, out = []) {
  if (Array.isArray(tree)) { for (const n of tree) findAll(n, match, out); return out; }
  if (!tree || typeof tree !== "object") return out;
  if (match(tree)) out.push(tree);
  findAll(tree.children, match, out);
  return out;
}

const phase = n => ({ id: `p${n}`, label: `Phase ${n}`, tasks: [{ id: `t${n}`, text: "Run checks", status: "in_progress" }] });
const sampleKanban = [phase(1)];
const props = (over) => ({ kanban: sampleKanban, planMeta: {}, onClose: () => {}, onAbort: () => {}, foreground: true, ...over });

check("Escape closes a foreground kanban once and never reaches app.interrupt", () => {
  const s = setup();
  let closed = 0;
  const k = s.mountKanban(props({ onClose: () => closed++ }));
  const ev = s.press();
  assert.equal(closed, 1);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(s.interrupts.count, 0, "the keymap skips the Escape the kanban prevented");
  k.unmount();
  assert.equal(s.doc.sets.bubble.size, 0, "listener removed on unmount");
  s.press();
  assert.equal(closed, 1);
});

check("IME composition Escape does not close the kanban", () => {
  const s = setup();
  let closed = 0;
  s.mountKanban(props({ onClose: () => closed++ }));
  s.press({ isComposing: true });
  assert.equal(closed, 0);
});

check("Escape already handled by an earlier listener leaves the kanban open", () => {
  const s = setup();
  let closed = 0;
  s.mountKanban(props({ onClose: () => closed++ }));
  s.win.addEventListener("keydown", e => e.preventDefault(), true);
  s.press();
  assert.equal(closed, 0);
});

check("Escape leaves the kanban open while an overlay sits in front of it", () => {
  const s = setup();
  let closed = 0;
  const k = s.mountKanban(props({ onClose: () => closed++, foreground: false }));
  s.press();
  assert.equal(closed, 0);
  // Once the front overlay closes, Escape dismisses the kanban again.
  k.render(props({ onClose: () => closed++ }));
  s.press();
  assert.equal(closed, 1);
});

check("running state renders a Close footer button", () => {
  const s = setup();
  let closed = 0;
  const k = s.mountKanban(props({ onClose: () => closed++ }));
  const closeBtn = findAll(k.tree, n => n.type === "button" && n.children.includes("close"))[0];
  assert.ok(closeBtn, "running footer includes Close button");
  closeBtn.props.onClick();
  assert.equal(closed, 1);
});

check("1-2 phases stretch to full width; 3 keep the stylesheet grid", () => {
  const s = setup();
  const colsStyle = kanban => findAll(s.mountKanban(props({ kanban })).tree, n => n.props?.className === "kanban-cols")[0].props.style;
  assert.equal(colsStyle([phase(1)]).gridTemplateColumns, "repeat(1, 1fr)");
  assert.equal(colsStyle([phase(1), phase(2)]).gridTemplateColumns, "repeat(2, 1fr)");
  assert.equal(colsStyle([phase(1), phase(2), phase(3)]), undefined);
});

console.log(`test-plan-kanban: ${passed} checks passed`);
