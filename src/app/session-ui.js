// Per-tab UI state the desktop owns itself (issue #28): the composer's
// draft and plan mode. omp knows nothing about either, so the bridge
// snapshot cannot carry them; the React layer keeps one entry per tab in
// a plain object keyed by session id, and switching tabs swaps entries.
//
// Exposes `window.OMP_SESSION_UI`; wrapped as an IIFE per the project rule
// for plain <script> tags (see AGENTS.md "IIFE rule"). Pure, so the
// isolation and transition rules are testable (test-session-ui.mjs).
(function () {
  // ── Generic per-tab map ──────────────────────────────────────────────
  // `idle` is the shared default of a tab with no entry. An update that
  // returns `idle` itself drops the entry instead of storing a copy.

  function entryOf(map, id, idle) {
    return id && Object.hasOwn(map, id) ? map[id] : idle;
  }

  /** `fn(entry) → entry` applied to tab `id` only. A falsy id (no tab
   *  open) and an unchanged entry both return `map` itself, so a React
   *  state setter bails out instead of re-rendering. */
  function updateEntry(map, id, idle, fn) {
    if (!id) return map;
    const prev = entryOf(map, id, idle);
    const next = fn(prev);
    if (next === prev) return map;
    if (next === idle) {
      const { [id]: _dropped, ...rest } = map;
      return rest;
    }
    return { ...map, [id]: next };
  }

  /** Drops the entries of closed tabs. Same reference when every entry
   *  still belongs to an open tab. */
  function pruneEntries(map, liveIds) {
    const live = new Set(liveIds);
    let out = null;
    for (const id of Object.keys(map)) {
      if (live.has(id)) continue;
      if (!out) out = { ...map };
      delete out[id];
    }
    return out ?? map;
  }

  /** Gives each tab in `freshIds` (just opened) the start entry `value`,
   *  e.g. the `defaultSide` tweak for the side column. `value === idle`
   *  stores nothing (the idle default already reads as it). Same
   *  reference when nothing was added. */
  function seedEntries(map, freshIds, idle, value) {
    if (value === idle || value == null) return map;
    let out = null;
    for (const id of freshIds) {
      if (!id || Object.hasOwn(map, id)) continue;
      if (!out) out = { ...map };
      out[id] = value;
    }
    return out ?? map;
  }

  // ── Plan mode ────────────────────────────────────────────────────────
  // `mode`: the composer frames sends as plan feedback. `started`: the
  // first plan send already carried INTENT_FRAMING. `annotations`: block
  // comments on this tab's plan, keyed by its transcript's message index.

  const PLAN_IDLE = Object.freeze({ mode: false, started: false, annotations: Object.freeze({}) });

  /** Leaving plan mode forgets that the plan was framed, so re-entering
   *  frames the next send again. Annotations survive the toggle. */
  function togglePlan(plan) {
    return plan.mode
      ? { ...plan, mode: false, started: false }
      : { ...plan, mode: true };
  }

  /** `/plan`: always a fresh plan. */
  function enterPlan(plan) {
    return { ...plan, mode: true, started: false };
  }

  /** Approving ends the plan and spends its comments. */
  function approvePlan() {
    return PLAN_IDLE;
  }

  /** `value === null` removes the comment on block `idx`. */
  function annotatePlan(plan, idx, value) {
    const annotations = { ...plan.annotations };
    if (value === null) delete annotations[idx];
    else annotations[idx] = value;
    return { ...plan, annotations };
  }

  /** A plan-mode send: framed from now on, and its comments are spent. */
  function markPlanSent(plan) {
    return { ...plan, started: true, annotations: PLAN_IDLE.annotations };
  }

  // ── Composer draft ───────────────────────────────────────────────────
  // `pastes` maps a `[paste #N …]` token id to its collapsed text;
  // `pendingImages` counts image preparations still in flight for the tab
  // (each holds a slot under the image limit); `resolvingDrops` counts drops
  // in attach mode (Settings → Composer → Dropped files) whose previews are
  // not back yet — both block sending and both survive a send's reset;
  // `attachNote` lists the images recent adds did not attach (over the cap or
  // unreadable; OMP_IMAGES.addToNote) and the dropped files no `@` token can
  // carry (`unmentioned`, app/file-drop.js): a batch started with nothing in flight
  // replaces it, overlapping batches add to it; null when none were rejected;
  // `historyNav` is the tab's prompt-history recall position (an index into
  // the tab's history, app/prompt-history.js `step`), null when not recalling;
  // `dropped` maps the `@path` token of each file dragged onto the window
  // (app/file-drop.js) to its chip entry `{ path, name, kind, thumb }` — the
  // chip shows only while the text still holds the token.

  const DRAFT_IDLE = Object.freeze({
    text: "",
    attachments: Object.freeze([]),
    pastes: Object.freeze({}),
    pasteCounter: 0,
    pendingImages: 0,
    resolvingDrops: 0,
    attachNote: null,
    historyNav: null,
    dropped: Object.freeze({}),
  });

  // Only text and its paste payloads travel through history. Never roll
  // back asynchronous attachment work or retain images in an undo stack.
  function snapshot({ text, pastes, pasteCounter }, selection) {
    return { text, pastes, pasteCounter, selection: selection ?? [text.length, text.length] };
  }

  function finishComposition(draft) {
    const before = draft.edits?.group?.before;
    if (!before) return draft;
    const next = { ...draft, edits: { ...draft.edits, group: null } };
    return recordEdit({ ...next, ...before }, next, before.selection);
  }

  function recordEdit(draft, next, selection, input) {
    if (draft.text === next.text && draft.pastes === next.pastes && draft.pasteCounter === next.pasteCounter) return next;

    const composition = input?.composition;
    if (composition && draft.edits?.group?.composition === composition) return next;

    const pending = draft.edits?.group?.composition;
    if (pending) draft = finishComposition(draft);
    if (composition) {
      // Keep undo and redo untouched until the IME commits an actual change.
      return { ...next, dropped: draft.dropped, edits: {
        ...draft.edits, group: { composition, before: snapshot(draft, selection) },
      } };
    }
    const { undo = [], redo, group } = draft.edits ?? {};
    // Consecutive typing or deletion at the same caret is one operation.
    // Replacing a selection, pasting and app-driven edits start new steps.
    const continuous = input && ["insertText", "deleteContentBackward", "deleteContentForward"].includes(input.type)
      && selection && selection[0] === selection[1];
    const join = continuous && group?.type === input.type && group.caret === selection[0]
      && input.time - group.time < 1000;
    const edited = {
      ...next,
      edits: {
        undo: join ? undo : [...undo.slice(-99), snapshot(draft, selection)],
        redo: [],
        group: continuous ? input : null,
      },
    };
    // Undo/redo themselves transfer snapshots, so only a new edit can
    // discard the last text that referred to a dropped file.
    if (Object.keys(edited.dropped).length > 0 &&
        (pending || redo?.length || (join ? draft.text.includes("@") : undo.length === 100))) {
      return window.OMP_FILE_DROP?.pruneDropped(edited) ?? edited;
    }
    return edited;
  }

  function stepEdit(draft, redo, selection) {
    draft = finishComposition(draft);
    const [from, to] = redo ? ["redo", "undo"] : ["undo", "redo"];
    const edits = draft.edits;
    const restore = edits?.[from].at(-1);
    if (!restore) return draft;
    const { text, pastes, pasteCounter } = restore;
    return {
      ...draft, text, pastes, pasteCounter, historyNav: null,
      edits: {
        [from]: edits[from].slice(0, -1),
        [to]: [...edits[to], snapshot(draft, selection)],
        selection: restore.selection,
      },
    };
  }

  /** One Arrow Up (`dir` -1) / Down (+1) prompt-history recall in `draft`,
   *  through `step` (app/prompt-history.js). A recall starts only from an
   *  empty composer, as in omp's own editor (#55): Up on a typed draft moves the caret, it never
   *  replaces the draft. The recall position only means something while the
   *  text is still the entry it recalled; an edit, or the history list
   *  shrinking under it, makes the text a draft again. Returns the next
   *  draft, or null when the key is not a recall step. */
  function recallInDraft(draft, history, dir, step) {
    const at = draft.historyNav;
    const recalling = at !== null && history[at] === draft.text;
    if (!recalling && draft.text !== "") return null;
    const result = step(recalling ? at : null, history, dir);
    return result && { ...draft, text: result.text, historyNav: result.index };
  }

  // ── Collapsed pastes (#31) ───────────────────────────────────────────
  // A long paste goes into the textarea as a `[paste #N +K lines]` token;
  // its text waits in `draft.pastes[N]` until the send expands it.
  // `pasteCounter` keeps ids unique within one draft.

  const PASTE_TOKEN_RE = /\[paste #(\d+) \+\d+ lines?\]/g;
  // Lines above which a paste collapses: the `pasteCollapseLines` tweak,
  // clamped to what Settings offers; the char cap is fixed.
  const PASTE_LINES_DEFAULT = 5;
  const PASTE_LINES_MIN = 2;
  const PASTE_LINES_MAX = 50;
  const PASTE_MAX_CHARS = 500;

  function pasteLinesLimit(maxLines) {
    const n = typeof maxLines === "number" ? Math.round(maxLines) : NaN;
    if (!Number.isFinite(n)) return PASTE_LINES_DEFAULT;
    return Math.min(PASTE_LINES_MAX, Math.max(PASTE_LINES_MIN, n));
  }

  /** Clipboard text in the form a textarea value holds: the browser turns
   *  every CRLF/CR into LF on its own insert, so a collapsed paste must
   *  too, or inlining it later would change the draft under React. */
  function normalizePaste(raw) {
    return raw.replace(/\r\n?/g, "\n");
  }

  /** Lines as the user sees them: a final newline ends the last line, it
   *  doesn't open another one. */
  function pasteLineCount(raw) {
    // Counted, not split: the chip strip recounts every collapsed paste on
    // each keystroke, and a pasted log can run to thousands of lines.
    let lines = 1;
    for (let i = raw.indexOf("\n"); i !== -1 && i < raw.length - 1; i = raw.indexOf("\n", i + 1)) lines++;
    return lines;
  }

  function shouldCollapsePaste(raw, maxLines = PASTE_LINES_DEFAULT) {
    return raw.length > PASTE_MAX_CHARS || pasteLineCount(raw) > pasteLinesLimit(maxLines);
  }

  // The two draft edits below return `{ patch, caret }`: `patch` holds
  // only the fields the edit owns, so a caller merges it onto the latest
  // draft (`{ ...d, ...patch }`) without overwriting an image preparation
  // queued in the same tick. Both are edits, so both end a history recall.

  /** Puts `raw` into the draft as a new token over the selection
   *  `start`..`end`, with the caret after the token. */
  function collapsePaste(draft, raw, start, end) {
    const id = draft.pasteCounter + 1;
    const lines = pasteLineCount(raw);
    const token = `[paste #${id} +${lines} line${lines === 1 ? "" : "s"}]`;
    return {
      patch: {
        text: draft.text.slice(0, start) + token + draft.text.slice(end),
        pastes: { ...draft.pastes, [id]: raw },
        pasteCounter: id,
        historyNav: null,
      },
      caret: start + token.length,
    };
  }

  /** The collapsed pastes `text` still refers to, in order of first
   *  appearance, once each: `{ id, text, lines }`. A token whose paste is
   *  unknown (typed by hand, or left from a sent message) is plain text. */
  function pastesIn(text, pastes) {
    const seen = new Set();
    const out = [];
    for (const [, id] of text.matchAll(PASTE_TOKEN_RE)) {
      const raw = pastes[id];
      if (raw === undefined || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, text: raw, lines: pasteLineCount(raw) });
    }
    return out;
  }

  /** `text` with every known token replaced by its paste — what a send
   *  puts on the wire. One pass: a paste that itself contains token-shaped
   *  text is not expanded again. */
  function expandPastes(text, pastes) {
    return text.replace(PASTE_TOKEN_RE, (token, id) => pastes[id] ?? token);
  }

  /** Turns paste `id` back into editable text in the draft, at every token
   *  that refers to it, with the caret at the end of the first inlined
   *  copy; null when the draft holds no such token. */
  function inlinePaste(draft, id) {
    const raw = draft.pastes[id];
    if (raw === undefined) return null;
    let caret = -1;
    // `offset` indexes the original text, and nothing before the first
    // token of `id` changes, so it holds in the result too.
    const text = draft.text.replace(PASTE_TOKEN_RE, (token, tokenId, offset) => {
      if (tokenId !== id) return token;
      if (caret < 0) caret = offset + raw.length;
      return raw;
    });
    if (caret < 0) return null;
    const { [id]: _inlined, ...pastes } = draft.pastes;
    return { patch: { text, pastes, historyNav: null }, caret };
  }

  // A finished dictation belongs to its original open tab, not whichever
  // composer is visible when React processes the bridge snapshot.
  function appendDictation(drafts, liveIds, item, selection) {
    if (!item || !liveIds.includes(item.sessionId) || typeof item.text !== "string" || !item.text) return drafts;
    return updateEntry(drafts, item.sessionId, DRAFT_IDLE, draft => {
      const separator = draft.text && !/\s$/.test(draft.text) && !/^\s/.test(item.text) ? " " : "";
      return recordEdit(draft, { ...draft, text: draft.text + separator + item.text, historyNav: null }, selection);
    });
  }

  window.OMP_SESSION_UI = {
    entryOf, updateEntry, pruneEntries, seedEntries,
    PLAN_IDLE, togglePlan, enterPlan, approvePlan, annotatePlan, markPlanSent,
    DRAFT_IDLE, recallInDraft, recordEdit, stepEdit, finishComposition,
    appendDictation,
    PASTE_LINES_MIN, PASTE_LINES_MAX,
    normalizePaste, shouldCollapsePaste, collapsePaste, pastesIn, expandPastes, inlinePaste,
  };
})();
