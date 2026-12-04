#!/usr/bin/env node
// Regression script for src/app/stream-layout.js — pure grouping, duration,
// summary and wait-coalescing helpers for the opt-in "stream" message layout.
// Run: node tests/test-stream-layout.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ctx = vm.createContext({ console });
ctx.window = ctx;
ctx.OMP_I18N = { locale: "en" };
ctx.OMP_TR = (s) => s;
ctx.TOOL_META = { read: { label: "Read" }, bash: { label: "Bash" } };
vm.runInContext(readFileSync(join(root, "src/app/stream-layout.js"), "utf8"), ctx, { filename: "stream-layout.js" });
const S = ctx.OMP_STREAM_LAYOUT;

let passed = 0;
function check(label, fn) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL ${label}\n${err.message}`); process.exitCode = 1; }
}

check("pinnedPlan returns null for empty kanban and maps columns into phases", () => {
  assert.equal(S.pinnedPlan([]), null);
  assert.equal(S.pinnedPlan(null), null);
  const plan = S.pinnedPlan([
    { id: "p1", title: "Phase 1", tasks: [{ id: "t1", text: "Check logs", status: "done", extra: 1 }] },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), {
    type: "plan",
    title: "Plan",
    phases: [{ id: "p1", label: "Phase 1", tasks: [{ id: "t1", text: "Check logs", status: "done" }] }],
  });
});

check("isEmptyStreamMsg skips blank assistant placeholders including empty streaming shells", () => {
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", blocks: [{ type: "text", text: "  " }] }), true);
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", streaming: true, blocks: [] }), true);
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", streaming: true, thought: "hmm", blocks: [] }), false);
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", thought: "hmm", blocks: [] }), false);
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", failure: { headline: "err" }, blocks: [] }), false);
  assert.equal(S.isEmptyStreamMsg({ kind: "assistant", blocks: [{ type: "text", text: "hi" }] }), false);
  assert.equal(S.isEmptyStreamMsg({ kind: "tool", tool: "bash" }), false);
});

check("groupStreamItems groups >=2 consecutive steps across empty placeholders and keeps singletons", () => {
  const msgs = [
    { _id: 1, kind: "user", text: "go" },
    { _id: 2, kind: "assistant", thought: "**Checking**", blocks: [] },
    { _id: 3, kind: "assistant", blocks: [{ type: "text", text: "" }] }, // blank placeholder
    { _id: 4, kind: "tool", tool: "read", target: "a.js" },
    { _id: 5, kind: "job", jobId: "j1", label: "build" },
    { _id: 6, kind: "assistant", blocks: [{ type: "text", text: "done" }] },
    { _id: 7, kind: "tool", tool: "bash", target: "ls" },
    { _id: 8, kind: "tool", tool: "bash", hidden: true },
    { _id: 9, kind: "assistant", blocks: [{ type: "text", text: "tail" }] },
  ];
  const entries = S.groupStreamItems(msgs, (m) => !!m.hidden);
  assert.deepEqual(Array.from(entries, e => e.type), ["msg", "steps", "msg", "msg", "msg"]);
  assert.equal(entries[1].id, "2");
  assert.deepEqual(Array.from(entries[1].items, x => x.msg._id), [2, 4, 5]);
  assert.equal(entries[3].msg._id, 7, "single visible tool is not wrapped in a group");
});

check("stepGroupSummary merges categories and follows locale separator", () => {
  const items = [
    { msg: { kind: "tool", tool: "bash" } },
    { msg: { kind: "tool", tool: "python" } },
    { msg: { kind: "job" } },
    { msg: { kind: "tool", tool: "grep" } },
    { msg: { kind: "tool", tool: "glob" } },
    { msg: { kind: "assistant", thought: "plan" } },
  ];
  ctx.OMP_I18N.locale = "en";
  assert.equal(S.stepGroupSummary(items), "run 3, search 2, thinking 1");
  ctx.OMP_I18N.locale = "zh";
  assert.equal(S.stepGroupSummary(items), "run 3、search 2、thinking 1");
  ctx.OMP_I18N.locale = "en";
});

check("formatWorked uses wall-clock span including nearby edge gaps and falls back to summed durations", () => {
  const t0 = 1_700_000_000_000;
  const user = { kind: "user", ts: t0 };
  const reply = { kind: "assistant", ts: t0 + 95_000 };
  const items = [
    { msg: { kind: "tool", tool: "bash", _startMs: t0 + 10_000, duration: 5_000 } },
    { msg: { kind: "tool", tool: "read", _startMs: t0 + 40_000, duration: 2_000 } },
  ];
  assert.equal(S.formatWorked(items, user, reply), "1m 35s");
  // Edge gap > 5 minutes is ignored so historical pauses do not inflate worked time.
  assert.equal(S.formatWorked(items, { kind: "user", ts: t0 - 600_000 }, null), "32s");
  // No timestamps: falls back to summed tool durations.
  assert.equal(S.formatWorked([{ msg: { kind: "tool", duration: 400 } }], null, null), "<1s");
  assert.equal(S.formatWorked([{ msg: { kind: "tool", duration: 122_000 } }], null, null), "2m");
});

check("mergeStreamSteps coalesces consecutive still-running waits and keeps completion rows distinct", () => {
  const mkWait = (id, dur, status, jobId = "er-session") => ({
    idx: id,
    msg: {
      _id: id, kind: "tool", tool: "wait", status: "ok", duration: dur,
      waitJobs: [{ id: jobId, status }], output: [{ line: `snap-${id}`, color: "fg" }],
    },
  });
  const items = [
    mkWait(1, 5000, "running"),
    mkWait(2, 102300, "running"),
    mkWait(3, 3400, "running"),
    mkWait(4, 1, "completed"),
    { idx: 5, msg: { _id: 5, kind: "tool", tool: "todo", status: "ok" } },
  ];
  const merged = S.mergeStreamSteps(items);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].msg._id, 3, "keeps latest snapshot id");
  assert.equal(merged[0].msg._waitCount, 3);
  assert.equal(merged[0].msg.duration, 110700);
  assert.equal(merged[1].msg._id, 4, "completed wait stays separate");
  assert.equal(merged[1].msg._waitCount, undefined);
  assert.equal(merged[2].msg._id, 5);
});

check("stepBrief formats job, todo, prefixed tool titles and markdown thought headings", () => {
  assert.equal(S.stepBrief({ kind: "job", label: "build\nline2" }), "build");
  assert.equal(S.stepBrief({ kind: "tool", tool: "todo" }), "Updated the plan");
  assert.equal(S.stepBrief({ kind: "tool", tool: "read", title: "Read · src/app.js" }), "read src/app.js");
  assert.equal(S.stepBrief({ kind: "assistant", thought: "**First**\nbody\n**Latest**" }), "Latest");
});

check("stepGroupIcon and stepGroupTitle pick dominant icon and semantic intent/thought heading", () => {
  assert.equal(S.stepIconKind({ kind: "tool", tool: "grep" }), "search");
  assert.equal(S.stepIconKind({ kind: "job" }), "bash");
  assert.equal(S.stepIconKind({ kind: "assistant", thought: "plan" }), "thinking");
  const items = [
    { msg: { kind: "assistant", thought: "**Inspecting display config**\nDetails here" } },
    { msg: { kind: "tool", tool: "bash", target: "ls" } },
    { msg: { kind: "tool", tool: "bash", target: "rg foo" } },
  ];
  assert.equal(S.stepGroupIcon(items), "bash");
  assert.equal(
    S.stepGroupIcon([
      { msg: { kind: "tool", tool: "todo" } },
      { msg: { kind: "tool", tool: "todo" } },
      { msg: { kind: "tool", tool: "todo" } },
      { msg: { kind: "tool", tool: "read" } },
    ]),
    "read",
    "substantive work icon beats frequent todo updates",
  );
  assert.equal(S.stepGroupTitle(items), "Inspecting display config");
  assert.equal(
    S.stepGroupTitle([{ msg: { kind: "tool", tool: "bash", intent: "Check config files。" } }, ...items]),
    "Check config files",
  );
  assert.equal(S.stepGroupTitle([{ msg: { kind: "tool", tool: "bash", target: "ls" } }]), "");
});

console.log(`stream-layout: ${passed} checks passed`);
