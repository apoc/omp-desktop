/* ═════════════════════════════════════════════════════════════════════
   app/file-drop.js — files dragged onto the window as `@path` mentions in
   the composer draft (docs/architecture/file-drop.md). omp reads a
   mentioned file itself when a prompt is sent, so the desktop only writes
   the mention, keeps a chip per dropped path (`draft.dropped`) and takes
   the mention out again when the chip is removed. With Settings → Composer
   → Dropped files on "attach image", a dropped image is attached like a
   pasted one instead (`routeDrop`); everything else is still mentioned.

   The token rules mirror omp's `extractFileMentions` (oh-my-pi
   packages/coding-agent/src/utils/file-mentions.ts): a mention the desktop
   writes must read back as exactly the dropped path.
   ═════════════════════════════════════════════════════════════════════ */
(function () {
  // omp: MENTION_BOUNDARY_REGEX, LEADING_PUNCTUATION_REGEX, TRAILING_PUNCTUATION_REGEX.
  const BOUNDARY = /[\s([{<"'`]/;
  const LEADING = /^[`"'([{<]/;
  const TRAILING = /[)\]}>.,;:!?"'`]/;

  const quoted = token => token[1] === '"' || token[1] === "'";

  /** The mention token that omp reads back as exactly `path`, or null when
   *  none can (the path is then not mentioned): bare `@path`, else the path
   *  in double quotes, else in single quotes. */
  function mentionToken(path) {
    if (typeof path !== "string" || path === "") return null;
    // omp skips an `@s:` mention (its secrets namespace): a path on Windows drive S.
    const colon = path.indexOf(":");
    if (colon > 0 && path.slice(0, colon).toLowerCase() === "s") return null;
    if (!/[\s@"']/.test(path) && !LEADING.test(path) && !TRAILING.test(path[path.length - 1])) return `@${path}`;
    if (path !== path.trim()) return null; // omp trims a quoted body
    if (!path.includes('"')) return `@"${path}"`;
    if (!path.includes("'")) return `@'${path}'`;
    return null;
  }

  /** The last segment of `path` (either separator) for a chip label. */
  function baseName(path) {
    const trimmed = path.replace(/[\\/]+$/, "");
    return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
  }

  /** `text` with the tokens appended, space-separated after one separating
   *  space (none after whitespace or in an empty draft) and a trailing space
   *  to keep typing. */
  function appendMentions(text, tokens) {
    if (tokens.length === 0) return text;
    const gap = text === "" || /\s$/.test(text) ? "" : " ";
    return `${text}${gap}${tokens.join(" ")} `;
  }

  /** Where `token` stands as a mention in `text`: `{ start, end }` of each
   *  occurrence at a mention boundary. A bare token must also end where omp's
   *  `@path` match ends (whitespace, `@`, the end, after trailing
   *  punctuation), or `@/a/b` would be found inside `@/a/b/c`. */
  function occurrences(text, token) {
    const out = [];
    const bare = !quoted(token);
    for (let i = text.indexOf(token); i !== -1;) {
      const end = i + token.length;
      let after = end;
      while (bare && after < text.length && TRAILING.test(text[after])) after++;
      const ok = (i === 0 || BOUNDARY.test(text[i - 1])) && (!bare || after === text.length || /[\s@]/.test(text[after]));
      if (ok) out.push({ start: i, end });
      i = text.indexOf(token, ok ? end : i + 1);
    }
    return out;
  }

  /** The dropped entries (`dropped`: token → entry) whose token `text` still
   *  holds as a mention, as `{ token, ...entry }`, in order of first
   *  occurrence, once each. */
  function mentionsIn(text, dropped) {
    const found = [];
    for (const token of Object.keys(dropped)) {
      const first = occurrences(text, token)[0];
      if (first) found.push({ at: first.start, row: { token, ...dropped[token] } });
    }
    return found.sort((a, b) => a.at - b.at).map(f => f.row);
  }

  // Preview data is shared by the draft and its reachable text snapshots.
  function pruneDropped(draft) {
    let dropped = draft.dropped;
    const undo = draft.edits?.undo;
    const redo = draft.edits?.redo;
    for (const token in draft.dropped) {
      if (occurrences(draft.text, token).length ||
          undo?.some(({ text }) => occurrences(text, token).length) ||
          redo?.some(({ text }) => occurrences(text, token).length)) continue;
      if (dropped === draft.dropped) dropped = { ...dropped };
      delete dropped[token];
    }
    return dropped === draft.dropped ? draft : { ...draft, dropped };
  }

  /** `text` without every mention of `token`, each with one adjacent space
   *  (the one after it, else the one before), so no double space is left. */
  function removeMention(text, token) {
    let out = "";
    let at = 0;
    for (const { start, end } of occurrences(text, token)) {
      let from = start;
      let to = end;
      if (text[to] === " ") to++;
      else if (from > at && text[from - 1] === " ") from--;
      out += text.slice(at, from);
      at = to;
    }
    return out + text.slice(at);
  }

  /** What a drop event's paths become: `items` (`{ path, token, name }`, once
   *  per path) and `unmentioned` — the names of paths no token can carry,
   *  plus an empty name per path Rust could not read (`skipped`). With
   *  `attach` a path no token can carry is an item too (`token: null`): its
   *  image can still be attached (`routeDrop`). */
  function planDrop(paths, skipped, attach = false) {
    const items = [];
    const unmentioned = Array.from({ length: skipped }, () => "");
    for (const path of paths) {
      const token = mentionToken(path);
      if (token === null && !attach) unmentioned.push(baseName(path));
      else if (!items.some(i => i.path === path)) items.push({ path, token, name: baseName(path) });
    }
    return { items, unmentioned };
  }

  /** The composer's note on what a drop could not mention: `names` added to
   *  `note`'s `unmentioned` list (OMP_IMAGES.addToNote keeps the field). */
  function noteUnmentioned(note, names) {
    return { overCap: [], unreadable: [], ...note, unmentioned: [...(note?.unmentioned ?? []), ...names] };
  }

  /** `draft` after a drop: the tokens the text does not mention yet appended
   *  to it, a pending chip entry per item that has none (an entry already
   *  there keeps its preview), the unmentioned names in the note. */
  function dropInto(draft, { items, unmentioned }) {
    const dropped = { ...draft.dropped };
    for (const { token, path, name } of items) dropped[token] ??= { path, name, kind: "pending", thumb: null };
    const fresh = items.filter(i => occurrences(draft.text, i.token).length === 0);
    return {
      ...draft,
      text: appendMentions(draft.text, fresh.map(i => i.token)),
      dropped,
      historyNav: null,
      attachNote: unmentioned.length > 0 ? noteUnmentioned(draft.attachNote, unmentioned) : draft.attachNote,
    };
  }

  /** `draft` with the preview result (`{ kind, thumb }`) on `token`'s entry;
   *  untouched when the draft or its history no longer references the entry. */
  function withPreview(draft, token, { kind, thumb }) {
    const entry = draft.dropped[token];
    if (!entry) return draft;
    return { ...draft, dropped: { ...draft.dropped, [token]: { ...entry, kind, thumb } } };
  }

  /** Attach mode: a drop's `items` once their previews (`previews[i]` for
   *  `items[i]`) are back, in drop order. `images` (`{ name, image }`, the
   *  image an ImageContent of Rust's preview data) are for the caller to
   *  attach; `mention(draft)` is `draft` with every other item mentioned as
   *  `dropInto` does, its chip already carrying its preview, and the names of
   *  those no token can carry in the note. */
  function routeDrop(items, previews) {
    const images = [];
    const rest = [];
    const unmentioned = [];
    items.forEach((item, i) => {
      if (previews[i].kind === "image") images.push({ name: item.name, image: previews[i].image });
      else if (item.token === null) unmentioned.push(item.name);
      else rest.push(i);
    });
    const mention = draft => rest.reduce(
      (d, i) => withPreview(d, items[i].token, previews[i]),
      dropInto(draft, { items: rest.map(i => items[i]), unmentioned }),
    );
    return { images, mention };
  }

  /** `run(task)` calls `task()` (it returns a promise) with at most `limit`
   *  tasks running at once, the rest in call order, and settles as the task
   *  does. Bounds how many dropped-file previews (each up to an 8 MiB image
   *  as base64 over IPC) are in flight. */
  function limitConcurrency(limit) {
    let running = 0;
    const waiting = [];
    const next = () => {
      if (running >= limit || waiting.length === 0) return;
      running++;
      const { task, resolve, reject } = waiting.shift();
      Promise.resolve().then(task).then(resolve, reject).finally(() => { running--; next(); });
    };
    return task => new Promise((resolve, reject) => { waiting.push({ task, resolve, reject }); next(); });
  }

  window.OMP_FILE_DROP = {
    mentionToken, baseName, appendMentions, mentionsIn, removeMention, planDrop,
    dropInto, withPreview, pruneDropped, routeDrop, limitConcurrency,
  };
})();
