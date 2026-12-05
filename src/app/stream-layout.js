// Pure layout/grouping helpers for the opt-in "stream" message style
// (design/chat/chat-view.jsx).
//
// Exposes `window.OMP_STREAM_LAYOUT`; wrapped as an IIFE per the project rule
// for plain <script> tags (AGENTS.md "IIFE rule"). Pure and DOM-free
// (tests/test-stream-layout.mjs).
(function () {
  "use strict";

  /** The stream message style's one live task list, pinned under the latest
   *  message instead of inside the reply that made it: the session's todo
   *  state (the kanban columns, refreshed on every todo call and rebuilt for a
   *  replayed transcript). */
  function pinnedPlan(kanban) {
    if (!kanban?.length) return null;
    return {
      type: "plan",
      title: "Plan",
      phases: kanban.map(col => ({
        id: col.id,
        label: col.title,
        tasks: col.tasks.map(t => ({ id: t.id, text: t.text, status: t.status })),
      })),
    };
  }

  /** Blank assistant placeholders (tool-only turns or newly opened streaming
   *  shells with no text or thinking yet) would leave empty vertical gaps and
   *  prematurely collapse the trailing step group. */
  function isEmptyStreamMsg(m) {
    if (m.kind !== "assistant" || m.failure || m.retries) return false;
    if (m.thought) return false;
    return !(m.blocks?.some(b => b.type === "text" && b.text?.trim()));
  }

  /** Intermediate tool calls, background job completions, and thinking-only
   *  turns between visible replies collapse into one compact group. */
  function isStepMsg(m) {
    if (m.kind === "tool" || m.kind === "job") return true;
    if (m.kind === "assistant") {
      const hasText = m.blocks?.some(b => b.type === "text" && b.text?.trim());
      return !!m.thought && !hasText && !m.failure;
    }
    return false;
  }

  /** Groups consecutive intermediate steps (>=2) into `{ type: "steps", id, items }`
   *  entries while skipping hidden rows and blank assistant placeholders. */
  function groupStreamItems(messages, isHidden = () => false) {
    const out = [];
    let buf = [];
    const flush = () => {
      if (buf.length >= 2) {
        out.push({ type: "steps", id: String(buf[0].msg._id ?? buf[0].idx), items: buf });
      } else if (buf.length === 1) {
        out.push({ type: "msg", msg: buf[0].msg, idx: buf[0].idx });
      }
      buf = [];
    };
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (isHidden(m) || isEmptyStreamMsg(m)) continue;
      if (isStepMsg(m)) buf.push({ msg: m, idx: i });
      else { flush(); out.push({ type: "msg", msg: m, idx: i }); }
    }
    flush();
    return out;
  }

  function stepCategory(msg) {
    if (msg.kind === "job") return { key: "bash", label: OMP_TR("run") };
    if (msg.kind !== "tool") return { key: "thinking", label: OMP_TR("thinking") };
    switch (msg.tool) {
      case "bash":
      case "python":
      case "shell":  return { key: "bash",   label: OMP_TR("run") };
      case "read":   return { key: "read",   label: OMP_TR("read") };
      case "edit":   return { key: "edit",   label: OMP_TR("edit") };
      case "write":  return { key: "write",  label: OMP_TR("write file") };
      case "search":
      case "grep":
      case "glob":
      case "find":   return { key: "search", label: OMP_TR("search") };
      case "todo":   return { key: "todo",   label: OMP_TR("plan") };
      case "wait":   return { key: "wait",   label: OMP_TR("wait") };
      case "eval":   return { key: "eval",   label: OMP_TR("eval") };
      case "task":   return { key: "task",   label: OMP_TR("task") };
      default:       return { key: String(msg.tool ?? "tool"), label: String(msg.tool ?? "tool") };
    }
  }

  /** Compact categorized count summary for a settled step group
   *  (e.g. "run 6, read 2" / "运行 6、读取 2"). */
  function stepGroupSummary(items) {
    const counts = new Map();
    for (const { msg } of items) {
      const cat = stepCategory(msg);
      const cur = counts.get(cat.key);
      if (cur) cur.n += 1;
      else counts.set(cat.key, { label: cat.label, n: 1 });
    }
    const sep = window.OMP_I18N?.locale === "zh" ? "、" : ", ";
    return [...counts.values()].map(({ label, n }) => `${label} ${n}`).join(sep);
  }

  function _msgMs(m) {
    if (!m) return null;
    if (typeof m._startMs === "number" && m._startMs > 1e11) return m._startMs;
    if (typeof m.ts === "number" && m.ts > 1e11) return m.ts;
    return null;
  }

  /** Wall-clock duration for a step group (covering model thinking + tool gaps),
   *  falling back to summed tool durations when timestamps are absent. */
  function formatWorked(items, prevMsg, nextMsg) {
    let sumToolMs = 0;
    let minStart = Infinity;
    let maxEnd = 0;
    for (const { msg } of items) {
      const d = Number(msg.duration);
      const dur = Number.isFinite(d) && d > 0 ? d : 0;
      sumToolMs += dur;
      const s = _msgMs(msg);
      if (s != null) {
        if (s < minStart) minStart = s;
        const e = s + dur;
        if (e > maxEnd) maxEnd = e;
      }
    }
    // Include initial thinking gap after the user prompt and final synthesis gap
    // into the immediately following reply when timestamps are within 5 minutes.
    const MAX_EDGE_GAP = 300000;
    if (minStart < Infinity) {
      const ps = prevMsg?.kind === "user" ? _msgMs(prevMsg) : null;
      if (ps != null && minStart > ps && (minStart - ps) <= MAX_EDGE_GAP) minStart = ps;
      const ns = nextMsg && nextMsg.kind !== "user" ? _msgMs(nextMsg) : null;
      if (ns != null && ns > maxEnd && (ns - maxEnd) <= MAX_EDGE_GAP) maxEnd = ns;
    }
    const wallMs = minStart < Infinity && maxEnd > minStart ? (maxEnd - minStart) : 0;
    const totalMs = Math.max(wallMs, sumToolMs);
    if (totalMs <= 0) return "";
    const sec = Math.round(totalMs / 1000);
    if (sec < 1) return "<1s";
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem >= 5 ? `${min}m ${rem}s` : `${min}m`;
  }

  /** Key identifying a settled "still running" wait call for coalescing; returns
   *  null for non-waits, live/errored waits, or waits that report any finished
   *  job (which stay distinct). */
  function waitRunKey(msg) {
    if (msg.kind !== "tool" || msg.tool !== "wait" || msg.status === "running" || msg.isError) return null;
    const jobs = msg.waitJobs;
    if (!jobs?.length) return "";
    if (jobs.some(j => j.status !== "running")) return null;
    return jobs.map(j => j.id).sort().join(",");
  }

  /** Coalesce consecutive "still running" wait calls for the same job set inside
   *  a step group so polling loops show one compact row while keeping the final
   *  completion wait as its own distinct row. */
  function mergeStreamSteps(items) {
    const out = [];
    let i = 0;
    while (i < items.length) {
      const key = waitRunKey(items[i].msg);
      if (key === null) { out.push(items[i]); i++; continue; }
      let j = i + 1;
      let totalDur = Number(items[i].msg.duration) || 0;
      while (j < items.length && waitRunKey(items[j].msg) === key) {
        totalDur += Number(items[j].msg.duration) || 0;
        j++;
      }
      const count = j - i;
      if (count === 1) {
        out.push(items[i]);
      } else {
        const last = items[j - 1];
        out.push({ idx: last.idx, msg: { ...last.msg, duration: totalDur, _waitCount: count } });
      }
      i = j;
    }
    return out;
  }

  function stepBrief(msg) {
    if (!msg) return "";
    if (msg.kind === "job") return msg.label ? String(msg.label).split("\n")[0].trim() : OMP_TR("run");
    if (msg.kind === "tool") {
      if (msg.tool === "todo") return OMP_TR("Updated the plan");
      const cat = stepCategory(msg).label;
      const metaLabel = String(window.TOOL_META?.[msg.tool]?.label ?? msg.tool ?? "").trim();
      const raw = String(msg.target || msg.title || "").split("\n")[0].trim();
      const low = raw.toLowerCase();
      const pref = metaLabel.toLowerCase() + " · ";
      const detail = metaLabel && low.startsWith(pref)
        ? raw.slice(pref.length).trim()
        : (low === metaLabel.toLowerCase() || low === String(msg.tool ?? "").toLowerCase() ? "" : raw);
      return detail ? `${cat} ${detail}` : cat;
    }
    const t = String(msg.thought ?? "").replace(/\r\n/g, "\n").trim();
    const h = [...t.matchAll(/\*\*([^*\n]+)\*\*/g)].map(m => m[1].trim()).filter(Boolean);
    return h.length ? h[h.length - 1] : (t.split("\n").find(l => l.trim()) ?? "").trim();
  }

  /** Icon key for one stream step row or group header. */
  function stepIconKind(msg) {
    if (!msg) return "tool";
    if (msg.kind === "job") return "bash";
    if (msg.kind !== "tool") return "thinking";
    switch (msg.tool) {
      case "bash":
      case "python":
      case "shell":
      case "eval":   return "bash";
      case "search":
      case "grep":
      case "glob":
      case "find":   return "search";
      case "read":   return "read";
      case "edit":
      case "write":  return "edit";
      case "todo":   return "todo";
      case "wait":   return "wait";
      default:       return "tool";
    }
  }

  /** Dominant icon key for a step group header (prefers substantive work like
   *  bash/edit/search/read over bookkeeping todo/wait calls). */
  function stepGroupIcon(items) {
    const counts = new Map();
    for (const { msg } of items ?? []) {
      const k = stepIconKind(msg);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const pick = (order) => {
      let best = null;
      let bestN = 0;
      for (const k of order) {
        const n = counts.get(k) ?? 0;
        if (n > bestN) { best = k; bestN = n; }
      }
      return best;
    };
    return pick(["bash", "edit", "search", "read", "tool"])
      ?? pick(["todo", "wait", "thinking"])
      ?? "tool";
  }

  function _cleanHeading(raw) {
    const s = String(raw ?? "").replace(/\r\n/g, "\n").split("\n")[0]
      .replace(/^[-*•#>\s]+/, "").replace(/\*\*/g, "").replace(/[。.;；:：]+$/, "").trim();
    if (!s) return "";
    return s.length > 54 ? s.slice(0, 53).trimEnd() + "…" : s;
  }

  /** Semantic header title for a step group: prefers an agent-written tool
   *  `intent`, then the first thinking heading/line in the group; returns ""
   *  when none is available so the caller falls back to duration / status. */
  function stepGroupTitle(items) {
    for (const { msg } of items ?? []) {
      if (msg.kind === "tool" && msg.intent) {
        const clean = _cleanHeading(msg.intent);
        if (clean) return clean;
      }
    }
    for (const { msg } of items ?? []) {
      if (msg.kind === "assistant" && msg.thought) {
        const t = String(msg.thought).replace(/\r\n/g, "\n").trim();
        const h = t.match(/\*\*([^*\n]+)\*\*/);
        const clean = _cleanHeading(h ? h[1] : (t.split("\n").find(l => l.trim()) ?? ""));
        if (clean) return clean;
      }
    }
    return "";
  }

  window.OMP_STREAM_LAYOUT = {
    pinnedPlan,
    isEmptyStreamMsg,
    isStepMsg,
    groupStreamItems,
    stepCategory,
    stepGroupSummary,
    formatWorked,
    waitRunKey,
    mergeStreamSteps,
    stepBrief,
    stepIconKind,
    stepGroupIcon,
    stepGroupTitle,
  };
})();
