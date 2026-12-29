// Wires marked 18 (token-object renderer API) for everything the app renders
// through `dangerouslySetInnerHTML` (ui/markdown.jsx, ui/plan-annotations.jsx):
// highlight.js for code blocks, and the two gaps that would otherwise let
// agent output run script in the app's own privileged origin, which exposes
// `window.__TAURI__`:
//
// - Raw HTML. marked passes it through verbatim, and `<img onerror>`,
//   `<svg onload>`, `<details ontoggle>` or a `srcdoc` iframe run their
//   handlers the moment the markup is inserted. It is rendered as text
//   instead — every tag, block or inline, with no allowlist: a hand-written
//   sanitizer is exactly the thing that gets bypassed.
// - `javascript:` (or `data:`/`vbscript:`) link hrefs. They never fire the
//   webview's navigation-policy hook (`on_navigation`,
//   src-tauri/src/navigation_guard.rs): WebKit executes them inline while
//   resolving the click, before a navigation is even attempted (chromium and
//   WebView2 do the same). marked's own `cleanUrl` only `encodeURI`s the
//   href; it never checks the scheme.
//
// A file, not an inline <script>, so the release CSP can drop
// 'unsafe-inline' from script-src (scripts/build-frontend.mjs fails the build
// on any inline script). Loaded right after marked.min.js/highlight.min.js;
// both are parser-blocking, so they are already defined here.
(function () {
  // Fence `text` as a code block that its own content cannot close: a fixed
  // ``` fence lets an embedded ``` line end the block early, and everything
  // after it would be parsed as markdown. A backtick run longer than any
  // run inside is always safe. For callers that build markdown source
  // (message-queue.js's refusal notes); defined before the guard below so it
  // needs neither library.
  function fenceCode(text, lang = '') {
    const longest = (text.match(/`+/g) ?? []).reduce((n, r) => Math.max(n, r.length), 0);
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return fence + lang + '\n' + text + '\n' + fence;
  }
  // A file path `new URL` reads as a scheme: a Windows drive path (`C:/x.rs`,
  // a slash after the letter) or a bare file with a line (`main.rs:12`,
  // `main.rs:12-20`, `main.rs:12:5`). Neither shape can name a script
  // scheme. The `link` renderer below keeps such hrefs as anchors for the
  // file preview, and app/file-preview.js's `linkTarget` parses them;
  // defined before the guard below so that file needs neither library.
  const DRIVE_PATH = /^[a-z]:[/\\]/i;
  const BARE_FILE_LINE = /^\w[\w.-]*\.[a-z0-9]+:\d+(?:[-:]\d+)?$/i;
  function isSchemeLikeFilePath(href) {
    const s = String(href ?? '');
    return DRIVE_PATH.test(s) || BARE_FILE_LINE.test(s);
  }
  window.OMP_MARKDOWN = { fenceCode, isSchemeLikeFilePath };

  if (!window.marked || !window.hljs) return;
  // Since marked 15, renderers get raw token fields: `href`, `title`,
  // `lang`, raw HTML and an autolink's `text` arrive unescaped and must be
  // escaped here (and the `autolink` flag itself needs marked 18).
  const escapeHtml = (s) => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  // marked's own text escape (`escape(text, false)`): `<>"'` always, but a
  // well-formed `&…;` reference stays a reference — output is text-node
  // content, where a reference can only ever decode to a character.
  const escapeKeepingRefs = (s) => String(s)
    .replace(/[<>"']|&(?!(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|\w+);)/g, escapeHtml);
  // CommonMark decodes character references in a link destination or
  // title (`&amp;`, `&#106;`). Decode once, then check *and* emit that
  // same string: checking the raw text would let `&#106;avascript:`
  // pass as a relative URL and then decode to `javascript:` in the
  // attribute. Only `;`-terminated references are decoded, as CommonMark
  // requires — HTML text parsing would also expand legacy forms without
  // `;`, turning `?a=1&currency=USD` into `?a=1¤cy=USD`. Each one goes
  // through a <textarea> (RCDATA: decodes references, never creates
  // elements); a result longer than 2 UTF-16 units means the name was
  // invalid and only a prefix decoded, so the reference stays literal.
  const decoder = document.createElement('textarea');
  const decodeRefs = (s) => s.includes('&')
    ? s.replace(/&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/g, (ref) => {
        decoder.innerHTML = ref;
        const v = decoder.value;
        return v.length <= 2 ? v : ref;
      })
    : s;

  const XML_PROLOG = /^(?:\s|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*/;
  const SVG_OPEN = /^<svg(?=[\s/>])/;
  const SVG_USE = /(?:^|:)use$/i;
  const XML_TAG = /<(?:!--[\s\S]*?-->|!\[CDATA\[[\s\S]*?\]\]>|\?[\s\S]*?\?>|(\/)([^\s<>"'/=!?]+)\s*>|([^\s<>"'/=!?]+)(?=\s|\/?>)(?:[^<>"']|"[^"]*"|'[^']*')*>)/y;

  // Find the source boundary, not a sanitized SVG. Read whole tags (including
  // quoted attributes), comments and CDATA before counting nested SVGs.
  // Preview rejects <use> because nested <use> chains can hang the image decoder.
  function svgEnd(src, rejectUse = false) {
    let depth = 0;
    for (let at = 0; at !== -1; at = src.indexOf('<', XML_TAG.lastIndex)) {
      XML_TAG.lastIndex = at;
      const tag = XML_TAG.exec(src);
      if (!tag) break;
      const name = tag[2] ?? tag[3];
      if (!name) continue;
      if (rejectUse && SVG_USE.test(name)) return -1;
      if (name !== 'svg') continue;
      if (tag[1]) depth--;
      else if (!tag[0].endsWith('/>')) depth++;
      if (depth === 0) return XML_TAG.lastIndex;
      if (depth > 64) return -1;
    }
    return -1;
  }

  function svgBlock(src) {
    const end = SVG_OPEN.test(src) ? svgEnd(src) : -1;
    const trailing = end !== -1 && /^[ \t]*(?=\n|$)/.exec(src.slice(end));
    return trailing ? src.slice(0, end + trailing[0].length) : '';
  }

  // Only the image decoder sees SVG markup. Never inline it in the webview,
  // or make the data URL a navigation target.
  function svgPreview(code) {
    let svg = code.slice(XML_PROLOG.exec(code)[0].length).trimEnd();
    if (!SVG_OPEN.test(svg) || svgEnd(svg, true) !== svg.length) return '';
    XML_TAG.lastIndex = 0;
    const opening = XML_TAG.exec(svg)[0];
    if (!/\sxmlns\s*=/.test(opening.replace(/"[^"]*"|'[^']*'/g, ''))) {
      svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    let src;
    try { src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); }
    catch (_) { return ''; }
    return '<button type="button" class="md-svg" aria-label="Enlarge SVG diagram"><img alt="SVG" src="' + src + '"></button>';
  }

  window.marked.use({
    extensions: [{
      name: 'svgBlock',
      level: 'block',
      tokenizer(src) {
        const raw = this.lexer.options.svgPreview && svgBlock(src);
        if (raw) return { type: 'code', raw, text: raw, lang: 'svg' };
      },
    }],
    tokenizer: {
      // End a paragraph at an SVG block. Not an extension `start`: marked calls
      // that per paragraph without saying where the paragraph ends.
      paragraph(src) {
        if (!this.lexer.options.svgPreview) return false;
        let from = 0;
        for (const { 0: hit, index } of src.matchAll(/\n(?:<svg(?=[\s/>])|[ \t]*\n)/g)) {
          const reached = hit === '\n<svg'
            && this.rules.block.paragraph.exec(src.slice(from, index))?.[0].length === index - from;
          if (!reached) return false;
          if (svgBlock(src.slice(index + 1))) {
            return window.marked.Tokenizer.prototype.paragraph.call(this, src.slice(0, index));
          }
          from = index + 1;
        }
        return false;
      },
    },
    renderer: {
      // One renderer for both token kinds: a block (`<div>…`, a comment, a
      // `<script>` element on its own lines) and an inline tag inside a
      // paragraph, list item, heading, table cell or link text. A block
      // keeps paragraph spacing; its line breaks collapse like any text.
      html({ text, block }) {
        const shown = escapeHtml(text);
        return block ? '<p>' + shown.trimEnd() + '</p>\n' : shown;
      },
      // The `html` escape above does not stop the lexer from *acting* on a
      // tag: an inline `<pre>`, `<code>`, `<kbd>` or `<script>` switches it
      // into raw-block mode until the matching close tag (across paragraphs,
      // since one lexer queues the whole document), and every text token
      // lexed meanwhile is the raw source flagged `escaped: true`, which the
      // default renderer emits verbatim — so `wrap it in <code>` followed by
      // `<img/src=x onerror=…>` would render live. `escaped` is set nowhere
      // else; every other text token falls through (`false`) to marked's
      // default, which escapes it.
      text(token) {
        return token.escaped && !token.tokens ? escapeKeepingRefs(token.text) : false;
      },
      code({ text, lang }) {
        const code     = text ?? '';
        const language = (lang ?? '').split(/\s/)[0];
        const preview = this.options.svgPreview && language.toLowerCase() === 'svg'
          ? svgPreview(code) : '';
        let highlighted;
        try {
          highlighted = preview ? escapeHtml(code) : language && hljs.getLanguage(language)
            ? hljs.highlight(code, { language }).value
            : hljs.highlightAuto(code).value;
        } catch (_) {
          highlighted = escapeHtml(code);
        }
        const cls = language ? ' language-' + escapeHtml(language) : '';
        // Copy button (issue #33): plain markup, no handler — the release
        // CSP forbids inline ones. The markdown container's delegated
        // onClick (copyCodeBlockClick, ui/copy-button.jsx) copies the
        // sibling <code>'s textContent; its icon and label are CSS, so the
        // button adds no text to a manual selection.
        const block = '<pre class="code-block copy-host"><code class="hljs' + cls + '">' +
                      highlighted + '</code>' +
                      '<button class="copy-btn is-floating" type="button" aria-label="Copy code" title="Copy code"></button>' +
                      '</pre>';
        return preview ? preview + '<details><summary>SVG source</summary>' + block + '</details>' : block;
      },
      link({ href, title, tokens, text, autolink }) {
        // Only these schemes can ever be a legitimate chat/diff/plan
        // link; anything else (a script scheme, or an href `new URL`
        // can't even parse) renders as plain text - `inner` is the
        // rendered-safe inner HTML, so no anchor, no navigation
        // attempt, no policy hook to bypass.
        const inner = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
        // An autolink `<…>` resolves no references, so it stays literal.
        const url = autolink ? href : decodeRefs(href);
        let scheme = null;
        try { scheme = new URL(url, 'https://omp-desktop.invalid/').protocol; }
        catch (_) { /* leave scheme null - falls through to plain text */ }
        // A file path that only looks like a scheme stays a link for the
        // file preview (app-live.jsx), which claims the click; unclaimed,
        // navigation_guard.rs blocks it like any non-web scheme.
        if (scheme !== 'http:' && scheme !== 'https:' && scheme !== 'mailto:' && !isSchemeLikeFilePath(url)) {
          return inner;
        }
        let safeHref;
        try { safeHref = escapeHtml(encodeURI(url).replace(/%25/g, '%')); }
        catch (_) { return inner; }
        let out = '<a href="' + safeHref + '"';
        if (title) out += ' title="' + escapeHtml(decodeRefs(title)) + '"';
        return out + '>' + inner + '</a>';
      }
    }
  });
})();
