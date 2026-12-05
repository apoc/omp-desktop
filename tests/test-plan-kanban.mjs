#!/usr/bin/env node
// Regression script for src/design/panels.jsx — PlanKanban Escape dismissal
// (foreground-only), running-state Close footer action, and 1-2 column width.
// Run: node tests/test-plan-kanban.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
const code = Babel.transform(readFileSync(join(root, "src/design/panels.jsx"), "utf8"), { presets: ["react"] }).code;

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

function mountKanban(initialProps) {
  const listeners = new Map();
  let cleanup = null;
  const React = {
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useEffect(fn) {
      if (cleanup) { cleanup(); cleanup = null; }
      const ret = fn();
      if (typeof ret === "function") cleanup = ret;
    },
  };
  const win = {
    Icon: "Icon",
    TOOL_META: {},
    OMP_I18N: { useLocale: () => "en" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  runInNewContext(code, { window: win, React, OMP_TR: s => s });
  const render = (props) => win.PlanKanban(props);
  const tree = render(initialProps);
  const press = (ev) => {
    for (const fn of [...(listeners.get("keydown") ?? [])]) fn(ev);
  };
  return { tree, render, press, unmount: () => { if (cleanup) cleanup(); } };
}

function findAll(tree, match, out = []) {
  if (Array.isArray(tree)) { for (const n of tree) findAll(n, match, out); return out; }
  if (!tree || typeof tree !== "object") return out;
  if (match(tree)) out.push(tree);
  findAll(tree.children, match, out);
  return out;
}

const sampleKanban = [{ id: "p1", label: "Phase 1", tasks: [{ id: "t1", text: "Run checks", status: "in_progress" }] }];

check("Escape closes PlanKanban when foreground, and respects IME / defaultPrevented", () => {
  let closed = 0;
  const k = mountKanban({ kanban: sampleKanban, planMeta: {}, onClose: () => closed++, onAbort: () => {}, foreground: true });
  let prevented = false;
  k.press({ key: "Escape", isComposing: true, defaultPrevented: false, preventDefault: () => { prevented = true; } });
  assert.equal(closed, 0, "IME Escape ignored");
  k.press({ key: "Escape", isComposing: false, defaultPrevented: true, preventDefault: () => { prevented = true; } });
  assert.equal(closed, 0, "already-handled Escape ignored");
  k.press({ key: "Escape", isComposing: false, defaultPrevented: false, preventDefault: () => { prevented = true; } });
  assert.equal(closed, 1);
  assert.equal(prevented, true);
  k.unmount();
  k.press({ key: "Escape", isComposing: false, defaultPrevented: false, preventDefault: () => {} });
  assert.equal(closed, 1, "listener removed on unmount");
});

check("Escape does not close PlanKanban while another overlay sits in front of it", () => {
  let closed = 0;
  const k = mountKanban({ kanban: sampleKanban, planMeta: {}, onClose: () => closed++, onAbort: () => {}, foreground: false });
  k.press({ key: "Escape", isComposing: false, defaultPrevented: false, preventDefault: () => {} });
  assert.equal(closed, 0);
  // Once the foreground overlay closes, Escape dismisses Kanban again.
  k.render({ kanban: sampleKanban, planMeta: {}, onClose: () => closed++, onAbort: () => {}, foreground: true });
  k.press({ key: "Escape", isComposing: false, defaultPrevented: false, preventDefault: () => {} });
  assert.equal(closed, 1);
  k.unmount();
});

check("running state renders a Close footer button and stretches 1-2 column layouts", () => {
  let closed = 0;
  const k = mountKanban({ kanban: sampleKanban, planMeta: {}, onClose: () => closed++, onAbort: () => {}, foreground: true });
  const cols = findAll(k.tree, n => n.props?.className === "kanban-cols")[0];
  assert.equal(cols.props.style.gridTemplateColumns, "repeat(1, 1fr)");
  const closeBtn = findAll(k.tree, n => n.type === "button" && n.children.includes("close"))[0];
  assert.ok(closeBtn, "running footer includes Close button");
  closeBtn.props.onClick();
  assert.equal(closed, 1);
  k.unmount();
});

console.log(`test-plan-kanban: ${passed} checks passed`);
