#!/usr/bin/env node
// Regression script for src/app/accent.js — the `accent` tweak as the six
// CSS tokens the themes define, so an accent override also moves
// --accent-soft / --accent-glow / --accent-deep (focus rings, xterm
// selection), and the inks for text drawn on --accent and --accent-deep
// instead of leaving the theme preset's.
// Run: node tests/test-accent.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const win  = {};
// eslint-disable-next-line no-new-func
new Function("window", readFileSync(join(root, "src/app/accent.js"), "utf8"))(win);
const A = win.OMP_ACCENT;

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

check("accentTokens: all six tokens from a #rrggbb accent", () => {
  assert.deepEqual(A.accentTokens("#FF7AC6"), {
    "--accent": "#ff7ac6",
    "--accent-soft": "rgba(255, 122, 198, 0.12)",
    "--accent-glow": "rgba(255, 122, 198, 0.45)",
    "--accent-deep": "#bf5c95",
    "--accent-fg": "#131313",
    "--accent-deep-fg": "#131313",
  });
});

check("accentTokens: ink is white or #131313, and pure black where neither reaches 4.5:1", () => {
  assert.equal(A.accentTokens("#B85838")["--accent-fg"], "#ffffff");
  assert.equal(A.accentTokens("#8AF0C8")["--accent-fg"], "#131313");
  assert.equal(A.accentTokens("#777777")["--accent-fg"], "#000000");
});

check("accentTokens: --accent-deep-fg follows the darker derived colour, not the accent", () => {
  const t = A.accentTokens("#999999"); // deep #737373
  assert.equal(t["--accent-fg"], "#131313");
  assert.equal(t["--accent-deep"], "#737373");
  assert.equal(t["--accent-deep-fg"], "#ffffff");
});

check("accentTokens: #rgb shorthand expands", () => {
  assert.equal(A.accentTokens("#fff")["--accent"], "#ffffff");
  assert.equal(A.accentTokens(" #0F0 ")["--accent-soft"], "rgba(0, 255, 0, 0.12)");
});

check("accentTokens: the token names are the ones the themes define", () => {
  assert.deepEqual(Object.keys(A.accentTokens("#000000")), A.TOKEN_NAMES);
});

check("accentTokens: non-hex input gives null (theme tokens stay)", () => {
  for (const bad of ["", null, undefined, "red", "#12", "#12345", "rgb(1,2,3)", "#ggg"]) {
    assert.equal(A.accentTokens(bad), null, String(bad));
  }
});

check("sameColor: case and shorthand insensitive; non-hex never matches", () => {
  assert.equal(A.sameColor("#8AF0C8", "#8af0c8"), true);
  assert.equal(A.sameColor("#abc", "#AABBCC"), true);
  assert.equal(A.sameColor("#8AF0C8", "#C4FF3F"), false);
  assert.equal(A.sameColor("", "#8AF0C8"), false);
  assert.equal(A.sameColor("red", "red"), false);
});

function fakeRoot(classes, props) {
  return {
    classList: {
      remove: c => classes.delete(c), add: c => classes.add(c),
      [Symbol.iterator]: () => classes[Symbol.iterator](),
    },
    style: { removeProperty: k => props.delete(k), setProperty: (k, v) => props.set(k, v) },
  };
}

check("applyThemeTokens switches theme class and sets derived tokens only when accent differs", () => {
  const classes = new Set(["theme-phosphor"]);
  const props = new Map([["--accent", "#8AF0C8"]]);
  const root = fakeRoot(classes, props);
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#8AF0C8" });
  A.applyThemeTokens(root, "aurora", "#8af0c8");
  assert.deepEqual([...classes], ["theme-aurora"]);
  assert.equal(props.size, 0, "matching theme accent leaves tokens unset");
  A.applyThemeTokens(root, "daylight", "#FF7AC6");
  assert.deepEqual([...classes], ["theme-daylight"]);
  assert.deepEqual([...props.keys()], A.TOKEN_NAMES, "a custom accent sets all six tokens inline");
  assert.equal(props.get("--accent"), "#ff7ac6");
  assert.equal(props.get("--accent-fg"), "#131313");
  A.applyThemeTokens(root, "charcoal", "#8AF0C8");
  assert.deepEqual([...classes], ["theme-charcoal"]);
  assert.equal(props.size, 0, "matching computed accent clears all six tokens");
});

check("applyThemeTokens removes only theme-* classes, whichever theme was set", () => {
  const classes = new Set(["theme-ivory", "density-compact"]);
  const root = fakeRoot(classes, new Map());
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "#B85838" });
  A.applyThemeTokens(root, "charcoal", null);
  assert.deepEqual([...classes].sort(), ["density-compact", "theme-charcoal"]);
});

console.log(`accent: ${passed} checks passed`);
