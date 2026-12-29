/* ui/markdown.jsx — Markdown renderer using marked + highlight.js
   when available; falls back to plain text with HTML escaping. */

const { copyCodeBlockClick: _MdCopyClick } = window;

// Clicks in rendered markdown, delegated on its container: the code blocks'
// copy buttons, then links — `MarkdownLinkContext` carries a handler
// (app-live.jsx: the browser panel's localhost links), null for none.
const MarkdownLinkContext = React.createContext(null);
function useMarkdownClick() {
  const onLink = React.useContext(MarkdownLinkContext);
  return React.useCallback((e) => { _MdCopyClick(e); onLink?.(e); }, [onLink]);
}

const escapeText = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ── Markdown renderer — uses marked + highlight.js when available ─────────
const MarkdownContent = ({ text, streaming }) => {
  const html = React.useMemo(() => {
    if (!text) return '';
    if (!window.marked) {
      // marked not loaded — render plain text with escaped HTML
      return '<p>' + escapeText(text)
        .replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';
    }
    try { return window.marked.parse(text, { svgPreview: true }); }
    catch (_) { return '<pre>' + escapeText(text) + '</pre>'; }
  }, [text]);

  const onClick = useMarkdownClick();
  const [thumb, setThumb] = React.useState(null);
  const images = React.useMemo(() => (thumb ? [thumb.src] : null), [thumb]);
  const closeViewer = React.useCallback(() => setThumb(null), []);
  const thumbFor = React.useCallback(() => (thumb?.isConnected ? thumb : null), [thumb]);
  return (
    <>
      <div
        className={`md-content selectable${streaming ? ' md-streaming' : ''}`}
        onClick={(e) => {
          const img = e.target.closest?.('button.md-svg')?.firstElementChild;
          if (img?.naturalWidth) setThumb(img);
          else onClick(e);
        }}
        onErrorCapture={(e) => {
          const button = e.target.closest?.('button.md-svg');
          if (button) {
            button.hidden = true;
            if (button.nextElementSibling) button.nextElementSibling.open = true;
          }
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {thumb && (
        <ImageLightbox images={images} index={0} onClose={closeViewer} thumbFor={thumbFor} />
      )}
    </>
  );
};


Object.assign(window, { MarkdownContent, MarkdownLinkContext, useMarkdownClick });
