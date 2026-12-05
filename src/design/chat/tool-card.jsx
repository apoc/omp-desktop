/* chat/tool-card.jsx — Linear/Raycast-style card for one tool call,
   plus ScrubbableDiff (shown for `edit` tools with a parsed diff). */

const { Icon: _TC_Icon, TOOL_META: _TC_TOOL_META, EvalCell: _TC_EvalCell, CopyButton: _TC_Copy, CopyHost: _TC_CopyHost, CollapseToggle: _TC_Collapse, ImageThumbs: _TC_Thumbs, StreamStepIcon: _TC_StreamIcon } = window;
const { bashPreview: _TC_bashPreview } = window.OMP_COLLAPSE;
const { stepIconKind: _TC_iconKind } = window.OMP_STREAM_LAYOUT;
const { readTarget: _TC_readTarget, inProject: _TC_inProject } = window.OMP_FILE_PREVIEW;
const { formatBytes: _TC_size } = window.OMP_UPDATER;

// One open-in-git-browser button per file an edit (or a write) touched; a card whose
// paths are not known yet (a running edit in a mode the start frame does
// not name files for) shows none.
function DiffPaths({ msg, onOpenFile }) {
  const paths = msg.targets.filter(Boolean);
  return (
    <span className="diff-paths">
      {paths.map((p, i) => (
        <React.Fragment key={i}>
          {i > 0 && ", "}
          <button type="button" className="diff-path" onClick={() => onOpenFile?.(p)} title={OMP_TR("open in the git browser")}>{p}</button>
        </React.Fragment>
      ))}
    </span>
  );
}

// A read card's target and summary, the path opening the file preview
// (issue #39) when it is a project file; plus the images omp returned for
// it, opening the image viewer.
function _TC_ReadBody({ msg, projectRoot, onPreviewFile }) {
  const target = _TC_readTarget(msg.target);
  // A tab without a folder has no project to read from (Rust refuses it).
  const previewable = !!(onPreviewFile && projectRoot && target && _TC_inProject(target.path, projectRoot));
  return (
    <React.Fragment>
      <div className="tool-foot mono">
        <span style={{ color: "var(--fg-3)" }}>↳</span>
        {previewable ? (
          <button type="button" className="diff-path" onClick={() => onPreviewFile(target)} title={OMP_TR("Preview the file")}>{msg.target}</button>
        ) : (
          <span className="fp-path-outside" title={target ? OMP_TR("Outside the project: no preview") : undefined}>{msg.target}</span>
        )}
        {msg.summary && <span style={{ color: "var(--fg-4)" }}>· {msg.summary}</span>}
      </div>
      <_TC_Thumbs images={msg.images} className="tool-images" alt={OMP_TR("image the agent read")} />
    </React.Fragment>
  );
}

function ScrubbableDiff({ msg, onOpenFile }) {
  const total = msg.diff.length;
  const [pos, setPos]     = React.useState(total);
  const [hover, setHover] = React.useState(null);
  const trackRef          = React.useRef(null);

  // Auto-play: lines land in sequence on first mount
  React.useEffect(() => {
    let i = 0;
    setPos(0);
    const id = setInterval(() => {
      i += 1;
      setPos(i);
      if (i >= total) clearInterval(id);
    }, 70);
    return () => clearInterval(id);
  }, [total]);

  const visiblePos = hover != null ? hover : pos;

  const onScrub = (e) => {
    const r = trackRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    setHover(Math.max(1, Math.round((x / r.width) * total)));
  };

  return (
    <div className="diff-wrap">
      <div className="diff-head mono">
        <DiffPaths msg={msg} onOpenFile={onOpenFile} />
        <span className="diff-counts">
          <span style={{ color: "var(--diff-add-fg)" }}>+{msg.adds}</span>
          <span style={{ color: "var(--diff-rm-fg)" }}>−{msg.rems}</span>
        </span>
        <_TC_Copy className="diff-copy" label={OMP_TR("Copy diff")} text={msg.diffText} />
      </div>
      <div className="diff-body mono">
        <div className="diff-lines">
          {msg.diff.slice(0, visiblePos).map((l, i) => (
            <div key={i} className={`diff-line k-${l.kind} fade-up`}>
              <span className="diff-gutter">{l.line}</span>
              <span className="diff-mark">{l.kind === "add" ? "+" : l.kind === "rem" ? "−" : " "}</span>
              <span className="diff-code">{l.text}</span>
            </div>
          ))}
          {visiblePos < total && Array.from({ length: total - visiblePos }, (_, i) => (
            <div key={`g-${i}`} className="diff-line ghost">
              <span className="diff-gutter">·</span><span className="diff-mark"> </span>
              <span className="diff-code">━━━━━━━━━━━━━━━━━━━━━━━━━━━━</span>
            </div>
          ))}
        </div>
      </div>
      <div className="diff-track-wrap">
        <span className="mono" style={{ color: "var(--fg-4)", fontSize: "var(--d-text-xs)" }}>{OMP_TR("scrub")}</span>
        <div className="diff-track" ref={trackRef}
          onMouseMove={onScrub} onMouseLeave={() => setHover(null)}>
          <div className="diff-track-base" />
          {msg.diff.map((l, i) => (
            <div key={i}
              className={`diff-tick k-${l.kind}`}
              style={{ left: `${(i / total) * 100}%`, width: `${100 / total}%` }} />
          ))}
          <div className="diff-track-cursor"
            style={{ left: `${(visiblePos / total) * 100}%` }} />
        </div>
        <span className="mono" style={{ color: "var(--fg-4)", fontSize: "var(--d-text-xs)" }}>
          {visiblePos}/{total}
        </span>
      </div>
    </div>
  );
}

// ── Subagent progress panel (task / quick_task) ─────────────────────
const _TA_CLR = {
  pending:   "var(--fg-5)",
  running:   "var(--accent)",
  completed: "var(--fg-3)",
  failed:    "var(--rose)",
  aborted:   "var(--amber)",
};

// Each subagent row manages its own open/scroll state. `onInspect` opens
// the agent in the subagent manager (keyed by the AgentProgress id).
function TaskAgentRow({ sa, onInspect }) {
  const [isOpen, setIsOpen] = React.useState(false);
  const bodyRef   = React.useRef(null);
  const isRunning = sa.status === "running";
  const lines     = sa._stream?.length ? sa._stream
    : sa.output ? sa.output.split("\n") : [];
  const hasBody   = lines.length > 0;
  const clr       = _TA_CLR[sa.status] ?? "var(--fg-4)";
  const hint      = isRunning ? sa.lastIntent
    : (sa.status === "failed" || sa.status === "aborted") ? (sa.error ?? sa.status)
    : sa.task;

  // Auto-scroll the body div while the subagent is still running.
  React.useEffect(() => {
    if (isOpen && isRunning && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [lines.length, isOpen, isRunning]);

  return (
    <div className={`ta-row ta-${sa.status}`}>
      <div className="ta-top">
        <button className="ta-hd" onClick={() => hasBody && setIsOpen(o => !o)}
          style={{ cursor: hasBody ? "pointer" : "default" }}>
          <span className="dot" style={{
            background: clr, flexShrink: 0,
            ...(isRunning ? { animation: "pulseDot 1.4s ease-in-out infinite" } : {}),
          }} />
          <span className="ta-agent">{sa.agent}</span>
          {hint && <span className="ta-hint">· {hint}</span>}
          <div style={{ flex: 1 }} />
          {sa.toolCount  > 0 && <span className="chip muted mono ta-chip">{sa.toolCount}×</span>}
          {sa.tokens     > 0 && <span className="chip muted mono ta-chip">{sa.tokens >= 1000 ? `${(sa.tokens/1000).toFixed(1)}k` : sa.tokens}t</span>}
          {sa.durationMs > 0 && <span className="chip muted mono ta-chip">{sa.durationMs >= 1000 ? `${(sa.durationMs/1000).toFixed(1)}s` : `${sa.durationMs}ms`}</span>}
          {hasBody && <_TC_Icon name={isOpen ? "chev" : "chevR"} size={10} color="var(--fg-4)" />}
        </button>
        {onInspect && sa.id && (
          <button className="btn icon ghost ta-inspect" title={OMP_TR("inspect in subagent manager")} onClick={() => onInspect(sa.id)}>
            <_TC_Icon name="focus" size={11} />
          </button>
        )}
      </div>
      {isOpen && hasBody && (
        <div className="ta-body selectable" ref={bodyRef}>
          {lines.map((l, i) => <div key={i} className="ta-stream-line">{l || "\u00a0"}</div>)}
        </div>
      )}
    </div>
  );
}

function TaskPanel({ subagents, onInspect }) {
  return (
    <div className="task-panel">
      {subagents.map(sa => <TaskAgentRow key={sa.index} sa={sa} onInspect={onInspect} />)}
    </div>
  );
}

// `collapsed`: true/false when the body has a toggle, undefined when it is
// too short to collapse (app/chat-collapse.js). Collapsed, the body keeps a
// few lines in view: bash its last ones, everything else its first.
// In the stream message style a todo call reads as what it did, and a title
// that repeats the tool's name ("Todo todo" or "read · path") drops the repeat.
function _TC_title(msg, meta, stream) {
  if (!stream) return msg.title;
  const title = String(msg.title ?? "").trim();
  const label = String(meta.label ?? "").trim();
  const low = title.toLowerCase();
  const labelLow = label.toLowerCase();
  if (!title || low === labelLow) return "";
  const isSearch = msg.tool === "search" || msg.tool === "grep" || msg.tool === "glob" || msg.tool === "find";
  const fmt = (s) => (isSearch ? s.replace(/;(?=\S)/g, ", ") : s);
  for (const prefix of [labelLow, String(msg.tool ?? "").toLowerCase()]) {
    if (prefix && low.startsWith(prefix + " · ")) {
      return fmt(title.slice(prefix.length + 3).trim());
    }
  }
  return fmt(title);
}

function _TC_formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`;
}

function _TC_basename(p) {
  const s = String(p ?? "").trim();
  const idx = s.lastIndexOf("/");
  return idx >= 0 && idx < s.length - 1 ? s.slice(idx + 1) : s;
}

// Natural verb label for stream mode tool rows ("Ran", "Edited", "Read"...).
function _TC_streamVerb(msg, meta) {
  switch (msg.tool) {
    case "bash":
    case "python":
    case "shell":  return OMP_TR("Ran");
    case "read":   return OMP_TR("Read");
    case "edit":   return OMP_TR("Edited");
    case "write":  return OMP_TR("Wrote");
    case "search":
    case "grep":
    case "glob":
    case "find":   return OMP_TR("Searched");
    case "todo":   return OMP_TR("Updated plan");
    case "wait":   return OMP_TR("Waited");
    default:       return meta.label;
  }
}

// Inline read target for the stream message style: puts the clickable preview
// path and summary on the tool's single header line instead of a duplicate row.
function _TC_StreamReadTitle({ msg, projectRoot, onPreviewFile }) {
  const target = _TC_readTarget(msg.target);
  const previewable = !!(onPreviewFile && projectRoot && target && _TC_inProject(target.path, projectRoot));
  const display = _TC_basename(msg.target);
  const colonIdx = display.indexOf(":");
  const hasLineRange = colonIdx > 0 && /^\d/.test(display.slice(colonIdx + 1));
  const filePart = hasLineRange ? display.slice(0, colonIdx) : display;
  // Strip omp's internal ":raw" mode suffix from the visible line range (full
  // target remains in the tooltip).
  const linePart = hasLineRange ? display.slice(colonIdx).replace(/:raw$/i, "") : "";
  return (
    <span className="tool-title selectable" title={msg.target}>
      {previewable ? (
        <button type="button" className="tool-link" onClick={(e) => { e.stopPropagation(); onPreviewFile(target); }} title={OMP_TR("Preview the file")}>
          {filePart}
        </button>
      ) : (
        filePart
      )}
      {linePart && <span className="tool-sub">{linePart}</span>}
      {msg.summary && <span className="tool-sub"> · {msg.summary}</span>}
    </span>
  );
}

// Inline edit/write file summary with +adds -rems counts for the stream style.
function _TC_StreamFileTitle({ msg }) {
  const paths = (msg.targets ?? []).filter(Boolean);
  const full = paths.length ? paths.join(", ") : String(msg.target ?? "");
  const display = paths.length ? paths.map(_TC_basename).join(", ") : _TC_basename(full);
  const hasStats = msg.tool === "edit" && (msg.adds != null || msg.rems != null);
  return (
    <span className="tool-title selectable" title={full || undefined}>
      <span>{display}</span>
      {hasStats && (
        <span className="tool-diff-stat mono">
          <span className="is-add">+{msg.adds || 0}</span>
          <span className="is-rem">-{msg.rems || 0}</span>
        </span>
      )}
      {msg.tool === "write" && msg.bytes != null && (
        <span className="tool-sub"> · {_TC_size(msg.bytes)}</span>
      )}
    </span>
  );
}

// Inline wait summary for the stream style: job name(s), status, repeat count
// (when consecutive "still running" waits are coalesced), and total duration.
function _TC_StreamWaitTitle({ msg, running }) {
  const jobs = msg.waitJobs;
  const count = msg._waitCount > 1 ? msg._waitCount : 0;
  const dur = !running ? _TC_formatDuration(msg.duration) : "";
  if (!jobs?.length) {
    if (!count && !dur) return null;
    return (
      <span className="tool-title selectable">
        {count > 0 && <span className="tool-sub">×{count}{dur ? " · " : ""}</span>}
        {dur && <span className="tool-sub">{dur}</span>}
      </span>
    );
  }
  const ids = jobs.map(j => j.id).filter(Boolean);
  const shown = ids.length > 2 ? `${ids.slice(0, 2).join(", ")} +${ids.length - 2}` : ids.join(", ");
  const allDone = jobs.every(j => j.status === "completed");
  const hasFail = jobs.some(j => j.status === "failed" || j.status === "error");
  const statusLabel = hasFail ? OMP_TR("failed") : allDone ? OMP_TR("completed") : OMP_TR("running");
  const tip = jobs.map(j => `${j.id}${j.label ? ` — ${j.label}` : ""}`).join("\n");
  return (
    <span className="tool-title selectable" title={tip || undefined}>
      {shown && <span>{shown}</span>}
      {count > 0 && <span className="tool-sub"> ×{count}</span>}
      <span className="tool-sub">
        {shown || count ? " · " : ""}{statusLabel}
        {dur ? ` · ${dur}` : ""}
      </span>
    </span>
  );
}

// Inline todo summary for the stream style: action + task name + progress.
function _TC_StreamTodoTitle({ msg }) {
  const op = msg.todoOp;
  const task = msg.todoTask;
  const hasProg = msg.todoTotal > 0;
  const prog = hasProg ? `(${msg.todoDone ?? 0}/${msg.todoTotal})` : "";
  if (op === "done" && task) {
    return (
      <span className="tool-title selectable" title={task}>
        <span>{OMP_TR("Completed “{task}”", { task })}</span>
        {prog && <span className="tool-sub"> {prog}</span>}
      </span>
    );
  }
  if (op === "init" && hasProg) {
    return (
      <span className="tool-title selectable">
        <span className="tool-sub">{OMP_TR("Initialized {n} items", { n: msg.todoTotal })}</span>
      </span>
    );
  }
  if (task) {
    return (
      <span className="tool-title selectable" title={task}>
        <span>{task}</span>
        {prog && <span className="tool-sub"> {prog}</span>}
      </span>
    );
  }
  if (prog) {
    return (
      <span className="tool-title selectable">
        <span className="tool-sub">{prog}</span>
      </span>
    );
  }
  return null;
}

function ToolCard({ msg, idx, highlighted, onInspectSubagent, onOpenFile, onPreviewFile, projectRoot, collapsed, onToggleCollapse, stream = false }) {
  window.OMP_I18N.useLocale();
  const meta    = _TC_TOOL_META[msg.tool] || { color: "var(--fg-3)", icon: "circle", label: msg.tool };
  const running = msg.status === "running";
  const bashLines = collapsed && msg.output ? _TC_bashPreview(msg.output) : msg.output;
  const inlineRead = stream && msg.tool === "read" && !!msg.target;
  const inlineFile = stream && (msg.tool === "edit" || msg.tool === "write") && ((msg.targets?.length ?? 0) > 0 || !!msg.target);
  const canToggle = stream && collapsed !== undefined && !!onToggleCollapse;
  const onHeadClick = (e) => {
    if (!canToggle) return;
    if (e.target.closest("button, a")) return;
    if (window.getSelection?.()?.toString()) return;
    onToggleCollapse(msg._id, collapsed);
  };
  const showBody = !(stream && collapsed);
  const iconKind = stream ? _TC_iconKind(msg) : null;
  const plainTitle = (!inlineRead && !inlineFile && !(stream && (msg.tool === "wait" || msg.tool === "todo")))
    ? _TC_title(msg, meta, stream)
    : "";
  // For command rows in stream mode, the terminal icon replaces the redundant
  // "Ran" verb prefix whenever the command text itself is present.
  const hideStreamVerb = stream && (msg.tool === "bash" || msg.tool === "python" || msg.tool === "shell") && !!plainTitle;
  return (
    <div className={`row tool fade-up${highlighted ? " mm-hot" : ""}`} data-msg-idx={idx}>
      <div className="ass-rail">
        <div className="tool-glyph" style={{ borderColor: meta.color, color: meta.color }}>
          <_TC_Icon name={meta.icon} size={11} color={meta.color} />
        </div>
        <div className="ass-thread" />
      </div>
      <div className={`tool-card ${running ? "running" : "ok"}${msg.isError ? " is-error" : ""}`}>
        <div className={`tool-card-head${canToggle ? " is-toggleable" : ""}`} onClick={onHeadClick}>
          {stream && (running || msg.isError) && (
            <span className={`tool-dot ${running ? "is-running" : "is-error"}`} aria-hidden="true" />
          )}
          {stream && <_TC_StreamIcon kind={iconKind} />}
          {!hideStreamVerb && (
            <span className="tool-tag" style={{ color: meta.color, background: `color-mix(in oklab, ${meta.color} 14%, transparent)`, borderColor: `color-mix(in oklab, ${meta.color} 30%, var(--line))` }}>
              {stream ? _TC_streamVerb(msg, meta) : meta.label}
            </span>
          )}
          {inlineRead
            ? <_TC_StreamReadTitle msg={msg} projectRoot={projectRoot} onPreviewFile={onPreviewFile} />
            : inlineFile
            ? <_TC_StreamFileTitle msg={msg} />
            : stream && msg.tool === "wait"
            ? <_TC_StreamWaitTitle msg={msg} running={running} />
            : stream && msg.tool === "todo"
            ? <_TC_StreamTodoTitle msg={msg} />
            : (() => {
                const dur = stream && !plainTitle && !running ? _TC_formatDuration(msg.duration) : "";
                return (plainTitle || dur) ? (
                  <span className="tool-title selectable" title={plainTitle || undefined}>
                    {plainTitle}
                    {dur && <span className="tool-sub">{dur}</span>}
                  </span>
                ) : null;
              })()}
          <div className="tool-card-spacer" />
          {running ? (
            <span className="chip accent" style={{ animation: "pulseDot 1.4s infinite" }}>
              <span className="dot live" /> {OMP_TR("running")}
            </span>
          ) : (
            <span className="chip muted">
              <span className="mono">{msg.duration}{OMP_TR("ms")}</span>
            </span>
          )}
          <span className="chip muted mono">{msg.time}</span>
          {collapsed !== undefined && (
            <_TC_Collapse collapsed={collapsed} onToggle={() => onToggleCollapse(msg._id, collapsed)} />
          )}
        </div>

        {showBody && (
        <div className={!stream && collapsed ? `collapse-clip${msg.tool === "bash" ? " from-end" : ""}` : undefined}>
          {msg.tool === "search" && msg.preview && (
            <div className="tool-search">
              {msg.preview.map((p, i) => (
                <div key={i} className={`search-row ${p.hot ? "hot" : ""}`}>
                  <_TC_Icon name="file" size={11} color={p.hot ? "var(--accent)" : "var(--fg-3)"} />
                  <span className="mono" style={{ color: p.hot ? "var(--fg)" : "var(--fg-2)" }}>{p.file}</span>
                  <span className="mono" style={{ color: "var(--fg-4)", marginLeft: "auto" }}>{p.hits} {OMP_TR("hits")}</span>
                </div>
              ))}
            </div>
          )}

          {msg.tool === "read" && (inlineRead
            ? <_TC_Thumbs images={msg.images} className="tool-images" alt={OMP_TR("image the agent read")} />
            : <_TC_ReadBody msg={msg} projectRoot={projectRoot} onPreviewFile={onPreviewFile} />)}

          {msg.tool === "write" && !inlineFile && msg.targets?.length > 0 && (
            <div className="tool-foot mono">
              <span style={{ color: "var(--fg-3)" }}>↳</span>
              <DiffPaths msg={msg} onOpenFile={onOpenFile} />
              {msg.bytes != null && <span style={{ color: "var(--fg-4)" }}>· {_TC_size(msg.bytes)}</span>}
            </div>
          )}

          {msg.tool === "edit" && msg.diff && <ScrubbableDiff msg={msg} onOpenFile={onOpenFile} />}
          {msg.tool === "edit" && !msg.diff && (
            <div className="tool-foot mono">
              <span style={{ color: "var(--fg-3)" }}>↳</span>
              <DiffPaths msg={msg} onOpenFile={onOpenFile} />
              <span style={{ color: "var(--diff-add-fg)", marginLeft: 8 }} className="mono">+{msg.adds || 0}</span>
              <span style={{ color: "var(--diff-rm-fg)", marginLeft: 4 }} className="mono">−{msg.rems || 0}</span>
              {running && <span className="shimmer-text" style={{ marginLeft: "auto" }}>{OMP_TR("writing patch…")}</span>}
            </div>
          )}

          {(msg.tool === "bash" || (stream && msg.tool === "wait")) && bashLines && (
            // Copies the whole output, not just the lines shown.
            <_TC_CopyHost label={OMP_TR("Copy output")} text={msg.outputText}>
              <pre className="tool-bash mono selectable">
                {bashLines.map((l, i) => (
                  <div key={i} style={{ color: `var(--${l.color})` }}>{l.line}</div>
                ))}
              </pre>
            </_TC_CopyHost>
          )}

          {msg.tool === "eval" && msg.cells && (
            <div className="tool-eval">
              {msg.cells.map((cell, i) => <_TC_EvalCell key={i} cell={cell} />)}
            </div>
          )}
          {msg.tool === "task" && msg.subagents?.length > 0 && (
            <TaskPanel subagents={msg.subagents} onInspect={onInspectSubagent} />
          )}
        </div>
        )}
      </div>
    </div>
  );
}

Object.assign(window, { ToolCard, ScrubbableDiff });
