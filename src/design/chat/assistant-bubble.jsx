/* chat/assistant-bubble.jsx — assistant block (text + plan + thoughts +
   a failed request's failure) + InlinePlan (mini-plan rendered inline in the
   first plan reply). */

const { Icon: _ChatIcon, MarkdownContent: _ChatMd, AnnotablePlan: _ChatAP, CopyButton: _ChatCopy, CollapseToggle: _ChatCollapse } = window;

// Uniform 14px fine-line icons for the opt-in "stream" step tree and tool rows.
function StreamStepIcon({ kind = "tool" }) {
  return (
    <svg className="stream-ico" width="14" height="14" viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === "bash" && (
        <React.Fragment>
          <rect x="2" y="3" width="12" height="10" rx="2" />
          <path d="M5 6.8l2 1.7-2 1.7M8.3 10.2h2.7" />
        </React.Fragment>
      )}
      {kind === "search" && (
        <React.Fragment>
          <circle cx="7.2" cy="7.2" r="4.2" />
          <path d="M10.4 10.4l3 3" />
        </React.Fragment>
      )}
      {kind === "read" && (
        <React.Fragment>
          <path d="M4 2.5h5.2L12.5 5.8V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1z" />
          <path d="M9 2.5V6h3.5M5.6 8.6h4.8M5.6 11h3.2" />
        </React.Fragment>
      )}
      {kind === "edit" && (
        <path d="M10.8 2.8l2.4 2.4-7.2 7.2-3 .6.6-3 7.2-7.2z" />
      )}
      {kind === "todo" && (
        <React.Fragment>
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
          <path d="M5.4 8.2l1.8 1.8 3.5-3.8" />
        </React.Fragment>
      )}
      {kind === "wait" && (
        <React.Fragment>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M8 5.2V8l2 1.4" />
        </React.Fragment>
      )}
      {kind === "thinking" && (
        <path d="M3.2 7.6a4.8 4.8 0 1 1 8.8 2.6l.6 2.3-2.4-.5A4.8 4.8 0 0 1 3.2 7.6z" />
      )}
      {kind === "tool" && (
        <path d="M10.8 2.7a3 3 0 0 0-3.7 3.8l-4 4a1.3 1.3 0 1 0 1.8 1.8l4-4a3 3 0 0 0 3.8-3.7l-1.6 1.6-1.9-1.9 1.6-1.6z" />
      )}
    </svg>
  );
}

// Reasoning summaries arrive as Markdown ("**Heading**\n\nbody"): the stream
// message style preserves line breaks and renders bold runs softly without asterisks.
function _AB_thoughtText(text) {
  const clean = String(text ?? "").replace(/\r\n/g, "\n").trim().replace(/\n{3,}/g, "\n\n");
  return clean.split(/(\*\*[^*\n]+\*\*)/).map((part, i) =>
    /^\*\*[^*\n]+\*\*$/.test(part)
      ? <strong key={i} className="thought-bold">{part.slice(2, -2)}</strong>
      : part);
}

// One-line summary for the stream thinking header: while streaming pick the
// latest heading/line (current step); once settled pick the first one.
function _AB_thoughtSummary(text, streaming) {
  const raw = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!raw) return "";
  const headings = [...raw.matchAll(/\*\*([^*\n]+)\*\*/g)].map(m => m[1].trim()).filter(Boolean);
  if (headings.length > 0) return streaming ? headings[headings.length - 1] : headings[0];
  const lines = raw.split("\n").map(l => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  return (streaming ? lines[lines.length - 1] : lines[0]).replace(/^[-*•#>\s]+/, "").trim();
}

function InlinePlan({ plan, docked = false, onDismiss }) {
  window.OMP_I18N.useLocale();
  const bodyRef = React.useRef(null);
  const allTasks = plan.phases.flatMap(p => p.tasks);
  const total = allTasks.length;
  const done  = allTasks.filter(t => t.status === "done").length;
  const allDone = total > 0 && done === total;
  const singlePhase = docked && plan.phases.length === 1;
  const activeTaskId = docked ? (allTasks.find(t => t.status === "in_progress")?.id ?? null) : null;
  // Keep the current in-progress task visible inside long scrollable task lists
  // without touching the outer chat scroll position.
  React.useEffect(() => {
    if (!docked || !activeTaskId) return;
    const body = bodyRef.current;
    const row = body?.querySelector(".inline-task.status-in_progress");
    if (!body || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < body.scrollTop) body.scrollTop = Math.max(0, top - 8);
    else if (bottom > body.scrollTop + body.clientHeight) body.scrollTop = bottom - body.clientHeight + 8;
  }, [docked, activeTaskId]);
  return (
    <div className={`inline-plan${docked ? " is-docked" : " slide-in"}`}>
      {!docked && (
        <div className="inline-plan-head">
          <_ChatIcon name="plan" size={12} color="var(--accent)" />
          <span style={{ color: "var(--fg-2)", fontWeight: 600 }}>{plan.title}</span>
          <span className="chip muted">{total} {OMP_TR("tasks")}</span>
          <div style={{ flex: 1 }} />
          <button className="btn ghost" style={{ height: 22 }}>{OMP_TR("open kanban →")}</button>
        </div>
      )}
      {docked && allDone && onDismiss && (
        <button type="button" className="btn ghost icon inline-plan-dismiss" onClick={onDismiss} title={OMP_TR("close")}>
          <_ChatIcon name="close" size={10} />
        </button>
      )}
      <div className="inline-plan-body" ref={bodyRef}>
        {plan.phases.map((ph) => (
          <div key={ph.id} className="inline-phase">
            {!singlePhase && (
              <div className="inline-phase-head">
                <span className="mono" style={{ color: "var(--fg-3)" }}>{ph.label.toUpperCase()}</span>
                <span className="hr" />
              </div>
            )}
            {ph.tasks.map((t) => (
              <div key={t.id} className={`inline-task status-${t.status}`}>
                <span className="task-mark">
                  {docked ? (
                    t.status === "done" ? (
                      <svg className="task-done-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.35" />
                        <path d="M5.4 8.2l1.8 1.8 3.5-3.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : t.status === "in_progress" ? (
                      <span className="task-dots" aria-hidden="true"><i /><i /><i /><i /></span>
                    ) : (
                      <svg className="task-ring" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.35" />
                      </svg>
                    )
                  ) : (
                    <>
                      {t.status === "done" && <_ChatIcon name="check" size={10} />}
                      {t.status === "in_progress" && <span className="pulse-dot" />}
                      {t.status === "pending" && <span className="mono" style={{ color: "var(--fg-4)" }}>○</span>}
                    </>
                  )}
                </span>
                <span className="task-text selectable">{t.text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// The message's raw markdown, one text block after another — what the
// model wrote, code fences and line breaks included. A live message can
// carry an empty text block (a turn that went straight to a tool call).
const _messageText = (msg) => (msg.blocks ?? [])
  .filter((b) => b.type === "text" && b.text?.trim())
  .map((b) => b.text).join("\n\n");

// A request that failed for good — omp's own retries are behind it
// (app/turn-status.js `failureOf`). `retryable` (the "temporary" chip) is
// omp's live `prompt_result` verdict and unknown for a reloaded turn.
function _AB_Failure({ failure: f }) {
  const where = [f.provider, f.model].filter(Boolean).join(" · ");
  return (
    <div className="ass-failure">
      <div className="ass-failure-head">
        <span className="ass-failure-title">{OMP_TR("request failed")}</span>
        {f.httpStatus != null && <span className="chip danger mono">HTTP {f.httpStatus}</span>}
        {f.retryable && (
          <span className="chip warn" title={OMP_TR("omp already retried it; sending again later may work")}>{OMP_TR("temporary")}</span>
        )}
        {where && <span className="chip muted mono">{where}</span>}
      </div>
      <div className="ass-failure-msg selectable">{f.headline}</div>
      {f.raw !== f.headline && (
        <details className="ass-failure-raw">
          <summary>{OMP_TR("provider response")}</summary>
          <pre className="selectable">{f.raw}</pre>
        </details>
      )}
    </div>
  );
}

// How omp's automatic retries ended on this reply (app/turn-status.js
// `retryFinished`); the failed attempts left the conversation.
function _AB_Retries({ retries: r }) {
  const n = window.OMP_I18N.plural(r.failed, "{n} failed attempt", "{n} failed attempts", { n: r.failed });
  const [label, title] = r.outcome === "recovered"
    ? [OMP_TR("after {what}", { what: n }), OMP_TR("omp retried the request by itself until it answered")]
    : r.outcome === "stopped" ? [n, OMP_TR("Retrying was stopped")]
    : [n, OMP_TR("omp gave up retrying")];
  return <span className={`chip mono ${r.outcome === "recovered" ? "warn" : "muted"}`} title={title}>{label}</span>;
}

// `thoughtCollapsed`: true/false when the thinking has a toggle, undefined
// when it is too short to collapse (app/chat-collapse.js).
function AssistantBubble({ msg, idx, highlighted, annotable, annotations, onAnnotate, thoughtCollapsed, onToggleCollapse, stream = false }) {
  window.OMP_I18N.useLocale();
  const [localThoughtCollapsed, setLocalThoughtCollapsed] = React.useState(false);
  // A failed request has no text of its own; its copy is the provider's error.
  const copyText = msg.streaming ? "" : (_messageText(msg) || msg.failure?.raw || "");
  const streamThoughtCollapsed = thoughtCollapsed !== undefined ? thoughtCollapsed : localThoughtCollapsed;
  const toggleStreamThought = () => {
    if (thoughtCollapsed !== undefined && onToggleCollapse) onToggleCollapse(msg._id, thoughtCollapsed);
    else setLocalThoughtCollapsed(v => !v);
  };
  const thoughtSummary = stream && msg.thought ? _AB_thoughtSummary(msg.thought, !!msg.streaming) : "";
  return (
    <div className={`row assistant fade-up${highlighted ? " mm-hot" : ""}`} data-msg-idx={idx}>
      <div className="ass-rail">
        <div className={`ass-glyph${msg.failure ? " failed" : ""}`}>
          <_ChatIcon name="sparkle" size={11} color={msg.failure ? "var(--rose)" : "var(--accent)"} />
        </div>
        <div className="ass-thread" />
      </div>
      <div className="ass-body">
        {(!stream || msg.retries) && (
          <div className="ass-meta">
            <span className="mono" style={{ color: "var(--accent)" }}>{msg.model ?? "–"}</span>
            <span className="chip muted">{msg.time}</span>
            {msg.lead === "thinking" && (
              <span className="chip thinking-chip" style={{ color: "var(--lilac)", borderColor: "color-mix(in oklab, var(--lilac) 30%, var(--line))" }}>
                <_ChatIcon name="thinking" size={10} />
                {OMP_TR("thinking")}
              </span>
            )}
            {msg.retries && <_AB_Retries retries={msg.retries} />}
            {!stream && <_ChatCopy className="ass-copy" label={OMP_TR("Copy message")} text={copyText} />}
          </div>
        )}
        {msg.thought && (stream ? (
          <div className={`thought-stream${streamThoughtCollapsed ? " is-collapsed" : ""}`}>
            <button type="button" className="thought-head" aria-expanded={!streamThoughtCollapsed} onClick={toggleStreamThought}>
              <StreamStepIcon kind="thinking" />
              <span className="thought-label">
                {msg.streaming ? OMP_TR("Thinking…") : OMP_TR("Thought")}
              </span>
              {thoughtSummary && (msg.streaming || streamThoughtCollapsed) && (
                <span className="thought-summary">{thoughtSummary}</span>
              )}
              <_ChatIcon name="chev" size={11} />
            </button>
            {!streamThoughtCollapsed && (
              <div className="thought-body selectable">{_AB_thoughtText(msg.thought)}</div>
            )}
          </div>
        ) : (
          <div className={`thought selectable${thoughtCollapsed ? " is-collapsed" : ""}`}>
            <div className="thought-text">
              <span className="mono" style={{ color: "var(--fg-4)" }}>// </span>
              <span style={{ color: "var(--fg-3)", fontStyle: "italic" }}>{msg.thought}</span>
            </div>
            {thoughtCollapsed !== undefined && (
              <_ChatCollapse collapsed={thoughtCollapsed} onToggle={() => onToggleCollapse(msg._id, thoughtCollapsed)} />
            )}
          </div>
        ))}
        {msg.blocks?.map((b, i) => {
          if (b.type === "text") {
            // Last message in plan mode: render annotatable blocks (not streaming)
            if (annotable && !msg.streaming) {
              return (
                <_ChatAP key={i} text={b.text}
                  annotations={annotations}
                  onAnnotate={onAnnotate} />
              );
            }
            return (
              <_ChatMd key={i} text={b.text}
                streaming={msg.streaming && i === msg.blocks.length - 1} />
            );
          }
          if (b.type === "plan") {
            // The stream style pins the plan under the conversation (chat-view.jsx).
            return stream ? null : <InlinePlan key={i} plan={b} />;
          }
          return null;
        })}
        {msg.failure && <_AB_Failure failure={msg.failure} />}
        {stream && copyText && (
          <div className="ass-foot">
            <_ChatCopy className="ass-copy" label={OMP_TR("Copy message")} text={copyText} />
          </div>
        )}
      </div>
    </div>
  );
}

Object.assign(window, { AssistantBubble, InlinePlan, StreamStepIcon });
