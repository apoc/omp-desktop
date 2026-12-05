/* chat/user-bubble.jsx — user-side bubble, right-aligned. */
const { ImageThumbs: _UB_ImageThumbs, CopyButton: _UB_Copy } = window;

function UserBubble({ msg, idx, highlighted, stream = false }) {
  window.OMP_I18N.useLocale();
  const bubble = (
    <div className="user-bubble selectable">
      <div className="user-meta">
        <span className="mono" style={{ color: "var(--fg-4)" }}>{msg.time}</span>
        <span className="chip muted">{OMP_TR("you")}</span>
      </div>
      <_UB_ImageThumbs images={msg.images} className="user-images" alt={OMP_TR("attached image")} />
      {msg.text && <div className="user-text">{msg.text}</div>}
    </div>
  );
  return (
    <div className={`row user fade-up${highlighted ? " mm-hot" : ""}`} data-msg-idx={idx}>
      {stream ? (
        <div className="user-col">
          {bubble}
          {msg.text && (
            <div className="user-foot">
              <_UB_Copy className="user-copy" label={OMP_TR("Copy message")} text={msg.text} />
            </div>
          )}
        </div>
      ) : bubble}
    </div>
  );
}

Object.assign(window, { UserBubble });
