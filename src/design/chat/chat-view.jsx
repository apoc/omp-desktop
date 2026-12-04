/* chat/chat-view.jsx — top-level chat surface. Sticks to the bottom while
   the user is already there; a manual scroll up unpins the view and shows
   a "Jump to latest" button instead of forcing the viewport back on every
   streamed update (issue #20). See app/scroll-pin.js for the pin state
   machine. Also routes each message to the right bubble component; the
   minimap-hover cross-highlight (mm-hot) flows through here via the
   `hoveredMsgIdx` prop. */

const { UserBubble: _CV_UserBubble, ToolCard: _CV_ToolCard, AssistantBubble: _CV_AssistantBubble, AskBubble: _CV_AskBubble, RetryRow: _CV_RetryRow, GoalRow: _CV_GoalRow, ApprovalRow: _CV_ApprovalRow, EarlierHistoryRow: _CV_EarlierHistoryRow, Icon: _CV_Icon, TOOL_META: _CV_TOOL_META, StreamStepIcon: _CV_StreamIcon } = window;
const { nextPinned: _CV_nextPinned, shouldRepin: _CV_shouldRepin, afterOutput: _CV_afterOutput } = window.OMP_SCROLL_PIN;
const { collapseStates: _CV_collapseStates, PREVIEW_LINES: _CV_PREVIEW_LINES } = window.OMP_COLLAPSE;
const { pinnedPlan: _CV_pinnedPlan, groupStreamItems: _CV_groupStreamItems, stepGroupSummary: _CV_stepGroupSummary, formatWorked: _CV_formatWorked, mergeStreamSteps: _CV_mergeStreamSteps, stepBrief: _CV_stepBrief, stepGroupIcon: _CV_stepGroupIcon, stepGroupTitle: _CV_stepGroupTitle } = window.OMP_STREAM_LAYOUT;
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
const JobRow = React.memo(function JobRow({ msg, idx, highlighted, stream = false }) {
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
          {stream && <_CV_StreamIcon kind="bash" />}
          <span className="tool-tag" style={{
            color,
            background: `color-mix(in oklab, ${color} 14%, transparent)`,
            borderColor: `color-mix(in oklab, ${color} 30%, var(--line))`,
          }}>{stream ? OMP_TR("Background") : label}</span>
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
function ChatView({ messages, kanban, stream = false, isStreaming = false, planMode, annotations, onAnnotate, hoveredMsgIdx, onAskAnswer, onAskDialogAnswer, onAskFormAnswer, onConfirmAsk, onCancelAsk, onGrantApproval, onStopRetry, hasProjectPath, onInspectSubagent, onOpenFile, onPreviewFile, projectRoot, foldModes, collapseAfter, collapseOverrides, onToggleCollapse, followOutput = true, submitKey = "enter", olderHistory, transcriptMax = 0, onLoadOlderHistory }) {
  const scrollRef      = React.useRef(null);
  const padRef         = React.useRef(null);
  const pinnedRef      = React.useRef(true);   // assume start pinned to bottom
  const prevTopRef     = React.useRef(0);
  const userScrollUntilRef = React.useRef(0);
  const pointerDownRef = React.useRef(false);
  const lastIdRef      = React.useRef(null);
  const renderedRef    = React.useRef(false); // first transcript effect done
  const followRef      = React.useRef(followOutput);
  followRef.current = followOutput;
  // Mirrors pinnedRef into render so the "Jump to latest" button can show —
  // scroll position itself must not force a re-render on every wheel tick.
  const [showJump, setShowJump] = React.useState(false);
  // While the user reads history: the last message shown when they left the
  // bottom. Newer blocks don't auto-collapse older ones meanwhile, so the
  // text being read doesn't fold away under the reader.
  const [collapseHorizon, setCollapseHorizon] = React.useState(null);

  const setPinned = (val) => {
    pinnedRef.current = val;
    setShowJump(!val);
    setCollapseHorizon(val ? null : lastIdRef.current);
  };

  // Track real user scroll gestures so layout shifts (docked plan mount/hide,
  // composer resize, step-group collapse, async WebKit scroll clamping) never
  // falsely unpin a view that was stuck to the bottom.
  const markUserScroll = (ms = 600) => {
    userScrollUntilRef.current = Math.max(userScrollUntilRef.current, performance.now() + ms);
  };
  const hasUserScrollIntent = () =>
    pointerDownRef.current || performance.now() < userScrollUntilRef.current;

  // Re-syncs prevTopRef after every programmatic scroll, or the next
  // nextPinned call would misread it as a user scroll-up.
  const stickToBottom = (el) => {
    el.scrollTop = el.scrollHeight;
    prevTopRef.current = el.scrollTop;
  };

  const onWheelScroll = () => { markUserScroll(600); };
  const onPointerScrollStart = () => { pointerDownRef.current = true; markUserScroll(600); };
  const onTouchScrollStart = () => { pointerDownRef.current = true; markUserScroll(800); };
  const onTouchScrollMove = () => { markUserScroll(800); };
  const onKeyScroll = (e) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "PageUp" || e.key === "PageDown" || e.key === "Home" || e.key === "End" || e.key === " ") {
      markUserScroll(600);
    }
  };

  React.useEffect(() => {
    const onPointerEnd = () => {
      if (!pointerDownRef.current) return;
      pointerDownRef.current = false;
      markUserScroll(300);
    };
    const onDocPointerDown = (e) => {
      // Allow clicking the side-rail minimap to smooth-scroll into history.
      if (e.target?.closest?.(".minimap-cell")) markUserScroll(1000);
    };
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("touchend", onPointerEnd);
    window.addEventListener("touchcancel", onPointerEnd);
    document.addEventListener("pointerdown", onDocPointerDown, true);
    return () => {
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("touchend", onPointerEnd);
      window.removeEventListener("touchcancel", onPointerEnd);
      document.removeEventListener("pointerdown", onDocPointerDown, true);
    };
  }, []);

  // Only a real user scroll — up and away from the bottom — unpins.
  // Scrolling back down near the bottom re-pins. See app/scroll-pin.js.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (pinnedRef.current && !hasUserScrollIntent()) {
      if (followRef.current) stickToBottom(el);
      else prevTopRef.current = el.scrollTop;
      return;
    }
    const pinned = _CV_nextPinned(pinnedRef.current, prevTopRef.current, el);
    prevTopRef.current = el.scrollTop;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const finalPinned = dist <= 1 ? true : pinned;
    if (finalPinned !== pinnedRef.current) setPinned(finalPinned);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    pointerDownRef.current = false;
    userScrollUntilRef.current = 0;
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
  // `followOutput` off nothing else scrolls (app/scroll-pin.js afterOutput).
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const repin = !renderedRef.current || _CV_shouldRepin(lastIdRef.current, messages);
    renderedRef.current = true;
    lastIdRef.current = messages[messages.length - 1]?._id ?? null;
    if (repin) {
      pointerDownRef.current = false;
      userScrollUntilRef.current = 0;
    }
    const next = _CV_afterOutput({ pinned: pinnedRef.current, follow: followRef.current, repin }, el);
    if (next.pinned !== pinnedRef.current) setPinned(next.pinned);
    if (next.stick) stickToBottom(el);
  }, [messages]);

  // Keep a pinned view on the latest line when either the viewport height
  // changes (docked task card, composer growth, window resize) or the inner
  // transcript content grows asynchronously (expanded blocks, media, status
  // rows) while followOutput is on.
  React.useEffect(() => {
    const el = scrollRef.current;
    const pad = padRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver((entries) => {
      if (!pinnedRef.current || hasUserScrollIntent()) return;
      const viewportChanged = entries.some(entry => entry.target === el);
      if (viewportChanged || followRef.current) stickToBottom(el);
    });
    ro.observe(el);
    if (pad) ro.observe(pad);
    return () => ro.disconnect();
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
    horizonId: collapseHorizon, hidden: window.OMP_TURN_STATUS.isHidden, liveOpen: stream,
  }), [messages, foldModes.thinking, foldModes.tool, collapseAfter, collapseOverrides, collapseHorizon, stream]);
  // Manual open/close overrides for stream step groups, keyed by the first step's id.
  const [stepGroupOpen, setStepGroupOpen] = React.useState({});
  // Dismissed signature for a completed docked plan (resets when a new plan appears).
  const [dismissedPlanSig, setDismissedPlanSig] = React.useState(null);
  // Compacted history to load (D8): while some exists and the cap has room.
  const showEarlier = window.OMP_OLDER_HISTORY.showRow(olderHistory, messages, transcriptMax);

  const rawPlan = stream ? _CV_pinnedPlan(kanban) : null;
  const planTasks = rawPlan ? rawPlan.phases.flatMap(p => p.tasks) : [];
  const planAllDone = planTasks.length > 0 && planTasks.every(t => t.status === "done");
  const planSig = rawPlan
    ? rawPlan.phases.map(p => `${p.label}:${p.tasks.map(t => `${t.text}=${t.status}`).join(",")}`).join("|")
    : "";
  const userMsgCount = React.useMemo(
    () => messages.reduce((n, m) => n + (m.kind === "user" ? 1 : 0), 0),
    [messages],
  );
  const donePlanStateRef = React.useRef({ sig: "", userCount: 0 });
  if (planAllDone) {
    if (donePlanStateRef.current.sig !== planSig) {
      donePlanStateRef.current = { sig: planSig, userCount: userMsgCount };
    }
  } else if (donePlanStateRef.current.sig) {
    donePlanStateRef.current = { sig: "", userCount: 0 };
  }
  const hasNewPromptAfterDoneTodo = React.useMemo(() => {
    if (!planAllDone) return false;
    if (userMsgCount > donePlanStateRef.current.userCount) return true;
    let lastTodo = -1;
    let lastUser = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].kind === "tool" && messages[i].tool === "todo") lastTodo = i;
      else if (messages[i].kind === "user") lastUser = i;
    }
    return lastTodo !== -1 && lastUser > lastTodo;
  }, [planAllDone, userMsgCount, messages]);
  const seenActivePlanRef = React.useRef(false);
  if (rawPlan && !planAllDone) seenActivePlanRef.current = true;
  // Auto-hide a completed docked plan 4 seconds after the run settles; a plan
  // that was already completed when opening a historical session stays hidden.
  React.useEffect(() => {
    if (!stream || !rawPlan || !planAllDone || isStreaming || dismissedPlanSig === planSig) return undefined;
    if (!seenActivePlanRef.current) {
      setDismissedPlanSig(planSig);
      return undefined;
    }
    const id = setTimeout(() => setDismissedPlanSig(planSig), 4000);
    return () => clearTimeout(id);
  }, [stream, rawPlan, planAllDone, isStreaming, planSig, dismissedPlanSig]);
  const pinnedPlan = rawPlan && !(planAllDone && (!seenActivePlanRef.current || dismissedPlanSig === planSig || hasNewPromptAfterDoneTodo))
    ? rawPlan
    : null;
  const dockedTaskCount = pinnedPlan ? planTasks.length : 0;
  // Keep a pinned chat view stuck to the latest line synchronously when the
  // docked task card appears, grows, or auto-hides.
  React.useLayoutEffect(() => {
    if (!stream || !pinnedRef.current || !scrollRef.current || hasUserScrollIntent()) return;
    stickToBottom(scrollRef.current);
  }, [stream, dockedTaskCount]);
  const _CV_InlinePlan = window.InlinePlan;

  const renderMessage = (m, i) => {
    const hl = hoveredMsgIdx === i;
    if (m.kind === "user")     return <_CV_UserBubble_M    key={m._id ?? i} idx={i} highlighted={hl} msg={m} stream={stream} />;
    if (m.kind === "compact")  return <CompactRow          key={m._id ?? i} msg={m} />;
    if (m.kind === "job")      return <JobRow              key={m._id ?? i} idx={i} highlighted={hl} msg={m} stream={stream} />;
    if (m.kind === "retry")    return <_CV_RetryRow        key={m._id ?? i} idx={i} highlighted={hl} msg={m} onStop={onStopRetry} />;
    if (m.kind === "goal")     return <_CV_GoalRow         key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
    if (m.kind === "approval") return <_CV_ApprovalRow     key={m._id ?? i} idx={i} highlighted={hl} msg={m} />;
    if (m.kind === "tool")     return <_CV_ToolCard_M      key={m._id ?? i} idx={i} highlighted={hl} msg={m} onInspectSubagent={onInspectSubagent}
      onOpenFile={onOpenFile} onPreviewFile={onPreviewFile} projectRoot={projectRoot} collapsed={collapsed[m._id]} onToggleCollapse={onToggleCollapse} stream={stream} />;
    if (m.kind === "ask")      return <_CV_AskBubble_M     key={m._id ?? i} idx={i} highlighted={hl} msg={m} onAnswer={onAskAnswer} onAnswerDialog={onAskDialogAnswer} onAnswerForm={onAskFormAnswer} onConfirm={onConfirmAsk} onCancelAsk={onCancelAsk} onGrant={onGrantApproval} hasProjectPath={hasProjectPath} submitKey={submitKey} />;
    return <_CV_AssistantBubble_M key={m._id ?? i} idx={i} highlighted={hl} msg={m}
      annotable={i === lastAsstIdx}
      annotations={annotations}
      onAnnotate={onAnnotate}
      thoughtCollapsed={collapsed[m._id]} onToggleCollapse={onToggleCollapse} stream={stream} />;
  };

  const streamEntries = React.useMemo(
    () => (stream ? _CV_groupStreamItems(messages, window.OMP_TURN_STATUS.isHidden) : null),
    [stream, messages],
  );

  const scrollArea = (
    <div className="chat-scroll selectable" ref={scrollRef} onScroll={onScroll}
      onWheel={onWheelScroll} onPointerDown={onPointerScrollStart}
      onTouchStart={onTouchScrollStart} onTouchMove={onTouchScrollMove} onKeyDown={onKeyScroll}>
      <div className="chat-pad" ref={padRef} style={_CV_PAD_STYLE}>
        {showEarlier && (
          <_CV_EarlierHistoryRow loading={!!olderHistory.loading} error={olderHistory.error ?? null} onLoad={onLoadOlderHistory} />
        )}
        {/* Note: after a trim, idx shifts for all surviving messages, causing a full
           re-render of memo'd bubbles in that notify cycle (bounded at MINIMAP_MAX -
           MINIMAP_COLS = 156). Streaming re-renders are unaffected. Driving annotable
           and scroll-targeting off _id instead of idx would make trim zero-cost for
           history, but requires a larger refactor. */}
        {stream ? streamEntries.map((entry, ei) => {
          if (entry.type === "msg") return renderMessage(entry.msg, entry.idx);
          const { id, items } = entry;
          const prevEntry = ei > 0 ? streamEntries[ei - 1] : null;
          const nextEntry = ei + 1 < streamEntries.length ? streamEntries[ei + 1] : null;
          const prevMsg = prevEntry?.type === "msg" ? prevEntry.msg : prevEntry?.items?.[prevEntry.items.length - 1]?.msg;
          const nextMsg = nextEntry?.type === "msg" ? nextEntry.msg : nextEntry?.items?.[0]?.msg;
          // Keep the trailing step group open across brief model thinking gaps
          // between tool calls so it does not flicker closed and reopen.
          const isTailLive = isStreaming && ei === streamEntries.length - 1;
          const live = items.some(({ msg: x }) => (x.kind === "tool" ? x.status === "running" : !!x.streaming)) || isTailLive;
          const hasErr = items.some(({ msg: x }) => x.kind === "tool" && !!x.isError);
          const hasHot = items.some(({ idx }) => hoveredMsgIdx === idx);
          const autoOpen = live || hasErr || hasHot;
          const open = Object.hasOwn(stepGroupOpen, id) ? stepGroupOpen[id] : autoOpen;
          const liveItem = items.findLast?.(({ msg: x }) => (x.kind === "tool" ? x.status === "running" : !!x.streaming))
            ?? [...items].reverse().find(({ msg: x }) => (x.kind === "tool" ? x.status === "running" : !!x.streaming));
          const worked = live ? "" : _CV_formatWorked(items, prevMsg, nextMsg);
          const groupIcon = _CV_stepGroupIcon(items);
          const semanticTitle = _CV_stepGroupTitle(items);
          const workedText = worked ? OMP_TR("Worked for {dur}", { dur: worked }) : "";
          const headLabel = semanticTitle
            || (live
              ? OMP_TR("Working…")
              : workedText || window.OMP_I18N.plural(items.length, "{n} step", "{n} steps", { n: items.length }));
          const summary = live ? _CV_stepBrief(liveItem?.msg ?? items[items.length - 1]?.msg) : _CV_stepGroupSummary(items);
          const briefText = semanticTitle
            ? (live ? OMP_TR("Working…") : [workedText, summary].filter(Boolean).join(" · "))
            : summary;
          return (
            <div key={`sg-${id}`} className={`step-group${open ? " is-open" : ""}${live ? " is-live" : ""}`}>
              <button type="button" className="step-group-head" aria-expanded={open}
                onClick={() => setStepGroupOpen(prev => ({ ...prev, [id]: !open }))}>
                <_CV_StreamIcon kind={groupIcon} />
                <span className="step-group-label">{headLabel}</span>
                <_CV_Icon name="chev" size={11} />
                {briefText && (!open || (semanticTitle && live)) && (
                  <span className="step-group-brief">{briefText}</span>
                )}
              </button>
              {open && (
                <div className="step-group-body">
                  {_CV_mergeStreamSteps(items).map(({ msg, idx }) => renderMessage(msg, idx))}
                </div>
              )}
            </div>
          );
        }) : messages.map((m, i) => (
          window.OMP_TURN_STATUS.isHidden(m) ? null : renderMessage(m, i)
        ))}
        {stream && isStreaming && (() => {
          // Show a quiet live indicator while the model is thinking between
          // tool calls or before the first token arrives.
          const hasActiveTail = messages.some(m =>
            !window.OMP_TURN_STATUS.isHidden(m) && (
              (m.kind === "tool" && m.status === "running") ||
              (m.kind === "assistant" && m.streaming && (m.thought || m.blocks?.some(b => b.type === "text" && b.text?.trim())))
            ));
          if (hasActiveTail) return null;
          return (
            <div className="stream-live-status">
              <span>{OMP_TR("Thinking…")}</span>
            </div>
          );
        })()}
        <div style={{ height: 24 }} />
      </div>
    </div>
  );
  const jumpButton = showJump && (
    <button type="button" className="chat-jump-latest" onClick={jumpToLatest}>
      <_CV_Icon name="chev" size={12} />
      {OMP_TR("Jump to latest")}
    </button>
  );

  return (
    <div className={`chat-wrap${pinnedPlan ? " has-docked-plan" : ""}`}>
      {stream ? (
        <div className="chat-stage">
          {scrollArea}
          {jumpButton}
        </div>
      ) : (
        <React.Fragment>
          {scrollArea}
          {jumpButton}
        </React.Fragment>
      )}
      {pinnedPlan && (
        <div className="docked-plan-wrap">
          <_CV_InlinePlan plan={pinnedPlan} docked={true} onDismiss={() => setDismissedPlanSig(planSig)} />
        </div>
      )}
    </div>
  );
}

Object.assign(window, { ChatView });
