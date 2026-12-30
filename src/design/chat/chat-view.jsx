/* chat/chat-view.jsx — top-level chat surface. Sticks to the bottom while
   the user is already there; a manual scroll up unpins the view and shows
   a "Jump to latest" button instead of forcing the viewport back on every
   streamed update (issue #20). See app/scroll-pin.js for the pin state
   machine. Also routes each message to the right bubble component; the
   minimap-hover cross-highlight (mm-hot) flows through here via the
   `hoveredMsgIdx` prop. */

const { UserBubble: _CV_UserBubble, ToolCard: _CV_ToolCard, AssistantBubble: _CV_AssistantBubble, AskBubble: _CV_AskBubble, RetryRow: _CV_RetryRow, GoalRow: _CV_GoalRow, ApprovalRow: _CV_ApprovalRow, EarlierHistoryRow: _CV_EarlierHistoryRow, Icon: _CV_Icon, TOOL_META: _CV_TOOL_META } = window;
const { nextPinned: _CV_nextPinned, shouldRepin: _CV_shouldRepin, afterOutput: _CV_afterOutput } = window.OMP_SCROLL_PIN;
const { collapseStates: _CV_collapseStates, PREVIEW_LINES: _CV_PREVIEW_LINES } = window.OMP_COLLAPSE;
// Lines a collapsed block keeps in view, for chat.css; one object, so a
// streaming frame does not diff a fresh style.
const _CV_PAD_STYLE = { "--collapse-lines": _CV_PREVIEW_LINES };

// ── Per-bubble memo wrappers ────────────────────────────────────────────────
// Primary streaming-perf win: only the live tail (new object ref per
// message_update) re-renders; stable messages bail out automatically.
// Created once at module load — React.memo returns a stable component type.
const _CV_UserBubble_M      = React.memo(_CV_UserBubble);
const _CV_ToolCard_M        = React.memo(_CV_ToolCard);
const _CV_AssistantBubble_M = React.memo(_CV_AssistantBubble);
const _CV_AskBubble_M       = React.memo(_CV_AskBubble);

const CompactRow = React.memo(function CompactRow({ msg }) {
  window.OMP_I18N.useLocale();
  const [open, setOpen] = React.useState(false);
  const pending  = msg.status === "pending";
  const error    = msg.status === "error";
  const COLOR    = error ? "var(--rose)" : "var(--lilac)";
  // Shared with the status bar / usage-stats panel (adapter.js). Gate on
  // the *source* value being non-null, not the formatted string —
  // `formatTokens(null)` returns the truthy "—" placeholder, which would
  // render an empty "— before" chip instead of hiding it.
  const tok      = window.formatTokens(msg.tokensBefore);
  const hasBody  = !!msg.summary && !pending && !error;

  return (
    <div className="row tool fade-up">
      <div className="ass-rail">
        <div className="tool-glyph" style={{ borderColor: COLOR, color: COLOR }}>
          <_CV_Icon name={error ? "warn" : "context"} size={11} color={COLOR} />
        </div>
        <div className="ass-thread" />
      </div>
      <div className={`tool-card ${pending ? "running" : "ok"}`}
        style={error ? { borderColor: "color-mix(in oklab, var(--rose) 35%, var(--line-bright))" } : {}}>
        <div className="tool-card-head"
          style={{ cursor: hasBody ? "pointer" : "default" }}
          onClick={() => hasBody && setOpen(o => !o)}>
          <span className="tool-tag" style={{
            color: COLOR,
            background: `color-mix(in oklab, ${COLOR} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${COLOR} 30%, var(--line))`,
          }}>compact</span>
          <span className="tool-title">
            {pending ? OMP_TR("compacting context\u2026")
              : error   ? OMP_TR("compaction failed")
              : (msg.shortSummary || OMP_TR("context compacted"))}
          </span>
          <div className="tool-card-spacer" />
          {pending && (
            <span className="chip accent" style={{ animation: "pulseDot 1.4s infinite" }}>
              <span className="dot live" />{" "}{OMP_TR("running")}
            </span>
          )}
          {!pending && !error && msg.tokensBefore != null && (
            <span className="chip muted mono">{tok} {OMP_TR("before")}</span>
          )}
          {error && <span className="chip" style={{ color: "var(--rose)" }}>{OMP_TR("failed")}</span>}
          {hasBody && <_CV_Icon name={open ? "chev" : "chevR"} size={10} color="var(--fg-4)" />}
        </div>
        {open && hasBody && (
          <div className="compact-body selectable">
            {msg.summary}
          </div>
        )}
      </div>
    </div>
  );
});

// A background job whose result omp just delivered (`async-result`,
// app/turn-status.js `finishedJobsOf`): the agent's next reply is what that
// result woke it for, so the job is named above it. Live-only, like tool
// cards — get_messages' merge keeps it in place.
const JobRow = React.memo(function JobRow({ msg, idx, highlighted }) {
  window.OMP_I18N.useLocale();
  const { color, icon, label } = _CV_TOOL_META.job;
  return (
    <div className={`row tool fade-up${highlighted ? " mm-hot" : ""}`} data-msg-idx={idx}>
      <div className="ass-rail">
        <div className="tool-glyph" style={{ borderColor: color, color }}>
          <_CV_Icon name={icon} size={11} color={color} />
        </div>
        <div className="ass-thread" />
      </div>
      <div className="tool-card ok">
        <div className="tool-card-head">
          <span className="tool-tag" style={{
            color,
            background: `color-mix(in oklab, ${color} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${color} 30%, var(--line))`,
          }}>{label}</span>
          <span className="tool-title" title={msg.label ?? undefined}>
            {msg.jobId} {OMP_TR("finished")}
            {msg.label && <span className="job-label"> · {msg.label}</span>}
          </span>
          <div className="tool-card-spacer" />
          {msg.type && <span className="chip muted mono">{msg.type}</span>}
          {msg.durationMs != null && <span className="chip muted mono">{window.OMP_SUBAGENTS.fmtDuration(msg.durationMs)}</span>}
        </div>
      </div>
    </div>
  );
});

// Collapsible blocks (#44, #43): `foldModes` (`{ thinking, tool }`) and
// `collapseAfter` are the tweaks, `collapseOverrides` this tab's
// `_id → collapsed` toggles, and `onToggleCollapse(id, collapsed)` flips one
// (app/chat-collapse.js). `followOutput` and `submitKey` are tweaks too: the
// first lets new output move a view at the bottom, the second is the ask
// editor's send chord. `olderHistory` (the snapshot's, #85), `transcriptMax`
// and `onLoadOlderHistory` drive the compacted-history row at the top.
function ChatView({ messages, planMode, annotations, onAnnotate, hoveredMsgIdx, onAskAnswer, onAskDialogAnswer, onAskFormAnswer, onConfirmAsk, onCancelAsk, onGrantApproval, onStopRetry, hasProjectPath, onInspectSubagent, onOpenFile, onPreviewFile, onOpenKanban, projectRoot, foldModes, collapseAfter, collapseOverrides, onToggleCollapse, followOutput = true, submitKey = "enter", olderHistory, transcriptMax = 0, onLoadOlderHistory }) {
  const scrollRef   = React.useRef(null);
  const padRef      = React.useRef(null);
  const pinnedRef   = React.useRef(true);   // assume start pinned to bottom
  const prevTopRef  = React.useRef(0);
  const lastIdRef   = React.useRef(null);
  const renderedRef = React.useRef(false); // first transcript effect done
  const followRef   = React.useRef(followOutput);
  followRef.current = followOutput;
  const repinActiveRef = React.useRef(false);
  // Mirrors pinnedRef into render so the "Jump to latest" button can show —
  // scroll position itself must not force a re-render on every wheel tick.
  const [showJump, setShowJump] = React.useState(false);
  // While the user reads history: the last message shown when they left the
  // bottom. Newer blocks don't auto-collapse older ones meanwhile, so the
  // text being read doesn't fold away under the reader.
  const [collapseHorizon, setCollapseHorizon] = React.useState(null);

  const setPinned = (val) => {
    pinnedRef.current = val;
    if (!val) repinActiveRef.current = false;
    setShowJump(!val);
    setCollapseHorizon(val ? null : lastIdRef.current);
  };

  // Re-syncs prevTopRef after every programmatic scroll, or the next
  // nextPinned call would misread it as a user scroll-up.
  const stickToBottom = (el) => {
    el.scrollTop = el.scrollHeight;
    prevTopRef.current = el.scrollTop;
  };

  const applyOutput = (el, repin) => {
    const next = _CV_afterOutput({ pinned: pinnedRef.current, follow: followRef.current, repin }, el);
    if (next.pinned !== pinnedRef.current) setPinned(next.pinned);
    if (next.stick) stickToBottom(el);
  };

  // Only a real user scroll — up and away from the bottom — unpins.
  // Scrolling back down near the bottom re-pins. See app/scroll-pin.js.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const pinned = _CV_nextPinned(pinnedRef.current, prevTopRef.current, el);
    prevTopRef.current = el.scrollTop;
    if (pinned !== pinnedRef.current) setPinned(pinned);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    repinActiveRef.current = true;
    stickToBottom(el);
    setPinned(true);
  };

  // Auto-scroll only while pinned and following output. A new message
  // block (tool card, new assistant turn, …) during a run must NOT itself
  // force a jump — that was issue #20: every streamed update snapped the
  // view to the bottom even while the user was reading history. Sending a
  // new prompt explicitly re-pins, and so does the transcript being reset
  // to empty (/new, a profile switch respawning the tab, or the tab itself
  // being torn down) — none of those change `activeSessionId`, so the `key`
  // remount on tab switch (app-live.jsx) doesn't reach them, and a leftover
  // unpinned state would otherwise strand the button over an empty chat.
  // The first render (that remount) also opens on the latest line. With
  // `followOutput` off nothing else scrolls, except media that loads late
  // after one of these (app/scroll-pin.js afterOutput).
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prevTailId = lastIdRef.current;
    const tailId = messages[messages.length - 1]?._id ?? null;
    const repin = !renderedRef.current || _CV_shouldRepin(prevTailId, messages);
    renderedRef.current = true;
    lastIdRef.current = tailId;
    repinActiveRef.current = repin || (repinActiveRef.current && tailId === prevTailId);
    applyOutput(el, repin);
  }, [messages]);

  // The composer below grows and shrinks on its own (the queue strip, image
  // attachments, a growing draft), shortening the viewport from below, and
  // late-loading images/SVGs can grow `.chat-pad` after render — both without
  // a scroll event or new message. Viewport resizes keep a pinned view stuck;
  // native capture `load`/`error` listeners on `.chat-pad` (not React's
  // `onLoadCapture`, so portalled ImageLightbox `<img>` events never reach it,
  // and `error` covers broken SVGs whose `onErrorCapture` opens `<details>`)
  // route media growth through `applyOutput(el, repinActiveRef.current)`
  // (completing an explicit repin even with `followOutput` off, without
  // pulling the view down on non-repin media or user-driven expansions).
  // `stickToBottom` and `applyOutput` touch refs and state setters only, so
  // the first render's copies stay valid.
  React.useEffect(() => {
    const el = scrollRef.current;
    const pad = padRef.current;
    if (!el || !pad) return undefined;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) stickToBottom(el);
    });
    ro.observe(el);
    const onMedia = (e) => {
      if (e.target?.tagName === "IMG" && pinnedRef.current) applyOutput(el, repinActiveRef.current);
    };
    pad.addEventListener("load", onMedia, true);
    pad.addEventListener("error", onMedia, true);
    return () => {
      ro.disconnect();
      pad.removeEventListener("load", onMedia, true);
      pad.removeEventListener("error", onMedia, true);
    };
  }, []);

  // Only the last completed assistant message is annotatable in plan mode
  let lastAsstIdx = -1;
  if (planMode) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].kind === "assistant" && !messages[i].streaming && !messages[i].superseded) { lastAsstIdx = i; break; }
    }
  }

  const collapsed = React.useMemo(() => _CV_collapseStates(messages, {
    ...foldModes, after: collapseAfter, overrides: collapseOverrides,
    horizonId: collapseHorizon, hidden: window.OMP_TURN_STATUS.isHidden,
  }), [messages, foldModes.thinking, foldModes.tool, collapseAfter, collapseOverrides, collapseHorizon]);
  // Compacted history to load (D8): while some exists and the cap has room.
  const showEarlier = window.OMP_OLDER_HISTORY.showRow(olderHistory, messages, transcriptMax);

  return (
    <div className="chat-wrap">
      <div className="chat-scroll selectable" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-pad" ref={padRef} style={_CV_PAD_STYLE}>
          {showEarlier && (
            <_CV_EarlierHistoryRow loading={!!olderHistory.loading} error={olderHistory.error ?? null} onLoad={onLoadOlderHistory} />
          )}
          {/* Note: after a trim, idx shifts for all surviving messages, causing a full
             re-render of memo'd bubbles in that notify cycle (bounded at MINIMAP_MAX -
             MINIMAP_COLS = 156). Streaming re-renders are unaffected. Driving annotable
             and scroll-targeting off _id instead of idx would make trim zero-cost for
             history, but requires a larger refactor. */}
          {messages.map((m, i) => {
            const hl = hoveredMsgIdx === i;
            if (window.OMP_TURN_STATUS.isHidden(m)) return null;
            if (m.kind === "user")    return <_CV_UserBubble_M    key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
            if (m.kind === "compact") return <CompactRow          key={m._id ?? i} msg={m} />;
            if (m.kind === "job")     return <JobRow              key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
            if (m.kind === "retry")   return <_CV_RetryRow        key={m._id ?? i} idx={i} highlighted={hl} msg={m} onStop={onStopRetry} />;
            if (m.kind === "goal")    return <_CV_GoalRow         key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
            if (m.kind === "approval") return <_CV_ApprovalRow    key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
            if (m.kind === "tool")    return <_CV_ToolCard_M      key={m._id ?? i} idx={i} highlighted={hl} msg={m} onInspectSubagent={onInspectSubagent}
              onOpenFile={onOpenFile} onPreviewFile={onPreviewFile} projectRoot={projectRoot} collapsed={collapsed[m._id]} onToggleCollapse={onToggleCollapse} />;
            if (m.kind === "ask")     return <_CV_AskBubble_M     key={m._id ?? i} idx={i} highlighted={hl} msg={m} onAnswer={onAskAnswer} onAnswerDialog={onAskDialogAnswer} onAnswerForm={onAskFormAnswer} onConfirm={onConfirmAsk} onCancelAsk={onCancelAsk} onGrant={onGrantApproval} hasProjectPath={hasProjectPath} submitKey={submitKey} />;
            return <_CV_AssistantBubble_M key={m._id ?? i} idx={i} highlighted={hl} msg={m}
              annotable={i === lastAsstIdx}
              annotations={annotations}
              onAnnotate={onAnnotate}
              onOpenKanban={onOpenKanban}
              thoughtCollapsed={collapsed[m._id]} onToggleCollapse={onToggleCollapse} />;
          })}
          <div style={{ height: 24 }} />
        </div>
      </div>
      {showJump && (
        <button type="button" className="chat-jump-latest" onClick={jumpToLatest}>
          <_CV_Icon name="chev" size={12} />
          {OMP_TR("Jump to latest")}
        </button>
      )}
    </div>
  );
}

Object.assign(window, { ChatView });
