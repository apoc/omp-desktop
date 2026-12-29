#!/usr/bin/env node
// Regression script for src/app/marked-setup.js — the marked renderers that
// keep agent output from running script in the app's privileged origin
// (window.__TAURI__): raw HTML, marked's raw-block text after an inline
// <pre>/<code>/<kbd>/<script>, and javascript:-style link hrefs.
// Loads the vendored marked + hljs and the setup file exactly as index.html
// does, then checks that no rendered element or attribute comes from input.
// Run: node tests/test-markdown.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (p) => readFileSync(join(root, "src", p), "utf8");

// decodeRefs feeds single `&…;` references through a <textarea>; this shim
// decodes the same way for numeric and the few named references used below,
// and leaves unknown names literal (as the browser's prefix-decode rejection
// does).
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', colon: ":", Tab: "\t", NewLine: "\n" };
const document = {
  createElement: () => {
    let value = "";
    return {
      set innerHTML(ref) {
        const m = /^&(?:#(\d+)|#[xX]([\da-fA-F]+)|([A-Za-z][A-Za-z\d]*));$/.exec(ref);
        value = !m ? ref
          : m[1] ? String.fromCodePoint(+m[1])
          : m[2] ? String.fromCodePoint(parseInt(m[2], 16))
          : NAMED[m[3]] ?? ref;
      },
      get value() { return value; },
    };
  },
};
const ctx = vm.createContext({ document, console, URL });
ctx.window = ctx;
for (const f of ["marked.min.js", "highlight.min.js", "app/marked-setup.js"]) {
  vm.runInContext(load(f), ctx, { filename: f });
}
const { marked } = ctx;
// The two ways the app renders markdown: MarkdownContent (ui/markdown.jsx)
// and one top-level token at a time (segmentPlan, ui/plan-annotations.jsx).
const renderers = {
  parse: (md) => marked.parse(md),
  chat: (md) => marked.parse(md, { svgPreview: true }),
  plan: (md) => marked.lexer(md)
    .filter((t) => t.type !== "space" && t.type !== "def")
    .map((t) => marked.parser([t]))
    .join(""),
};

// Everything the renderers themselves emit. Any other tag, or an attribute
// outside this list, can only have come from the input. `button` and
// `aria-label` are the code-block copy button (issue #33).
const TAGS = new Set(["p", "br", "strong", "em", "code", "pre", "span", "a", "ul", "ol", "li",
  "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "thead", "tbody", "tr",
  "th", "td", "del", "input", "img", "button", "details", "summary"]);
const ATTRS = new Set(["class", "href", "title", "align", "start", "type", "checked", "disabled", "src", "alt",
  "aria-label"]);
function liveMarkup(html) {
  const bad = [];
  for (const [tag, name, attrs] of html.matchAll(/<\/?([a-zA-Z][\w-]*)([^>]*)>/g)) {
    if (!TAGS.has(name.toLowerCase())) { bad.push(tag); continue; }
    // Consume quoted values too: spaces in "Copy code" don't start attributes.
    for (const [, attr] of attrs.matchAll(/\s([^\s="'>/]+)(?:="[^"]*")?/g)) {
      if (!ATTRS.has(attr.toLowerCase())) bad.push(tag);
    }
    const href = /\s(?:href|src)="([^"]*)"/.exec(attrs)?.[1];
    if (href && /^\s*(?:javascript|vbscript|data:text)/i.test(href)) bad.push(tag);
  }
  return bad;
}

let passed = 0;
function check(label, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`FAILED: ${label}`);
    throw err;
  }
  passed++;
}

const PAYLOADS = {
  "block <img onerror>": `<img src=x onerror="alert(1)">`,
  "block <svg onload>": `<svg onload="alert(1)"></svg>`,
  "block <script>": `<script>alert(1)</script>`,
  "block <details ontoggle>": `<details open ontoggle="alert(1)"><summary>s</summary>x</details>`,
  "block <iframe srcdoc>": `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
  "block <style>": `<style>body{display:none}</style>`,
  "comment then tag": `<!-- c --><img src=x onerror="alert(1)">`,
  "inline handler": `a <b onmouseover="alert(1)">b</b> c`,
  "inline <img> in list": `- item <img src=z onerror="alert(1)">`,
  "inline <img> in quote": `> <img src=q onerror="alert(1)">`,
  "inline <img> in table": `| a |\n|---|\n| <img src=t onerror="alert(1)"> |`,
  "inline <img> in heading": `# h <img src=h onerror="alert(1)">`,
  "inline <img> in link text": `[<img src=l onerror="alert(1)">](https://ok.test)`,
  "raw-block after <code>": `x <code> <img/src=x onerror=alert(1)>`,
  "raw-block after <pre>": `x <pre> <img src=x onerror=alert(1)//`,
  "raw-block after <kbd>": `press <kbd> <img/src=x onerror=alert(1)>`,
  "raw-block after <script>": `a <script> <img/src=x onerror=alert(1)>`,
  "raw-block across paragraphs": `Step 1: wrap in <code>\n\nStep 2: <img/src=x onerror=alert(1)>`,
  "raw-block overlay div": `x <code> <div/style=position:fixed;inset:0>`,
  "javascript: link": `[a](javascript:alert(1))`,
  "entity-hidden javascript: link": `[a](&#106;avascript:alert(1))`,
  "hex-entity javascript: link": `[a](&#x6A;avascript:alert(1))`,
  "named-entity colon link": `[a](javascript&colon;alert(1))`,
  "reference javascript: link": `[x][r]\n\n[r]: &#106;avascript:alert(1)`,
  "javascript: autolink": `<javascript:alert(1)>`,
  "data: link": `[a](data:text/html,<script>alert(1)</script>)`,
  // The file-path exceptions (#39) need a slash after a drive letter and a
  // `.ext:N` line suffix on a bare name.
  "drive-letter-shaped javascript: link": `[a](j:javascript:alert(1))`,
  "line-suffix-shaped javascript: link": `[a](javascript:1)`,
};

for (const [label, md] of Object.entries(PAYLOADS)) {
  for (const [mode, render] of Object.entries(renderers)) {
    check(`${label} (${mode}) renders no live markup`, () => {
      const html = render(md);
      assert.deepEqual(liveMarkup(html), [], html);
    });
  }
}

// ── What the user sees instead ───────────────────────────────────────────

check("block raw HTML is shown as its source text, in its own paragraph", () => {
  assert.equal(marked.parse('<div class="x">\nhi\n</div>\n\npara'),
    '<p>&lt;div class=&quot;x&quot;&gt;\nhi\n&lt;/div&gt;</p>\n<p>para</p>\n');
});

check("character references after a raw-block tag still read as characters", () => {
  assert.equal(marked.parse("wrap in <code>x then &amp; &#60; & <b>"),
    "<p>wrap in &lt;code&gt;x then &amp; &#60; &amp; &lt;b&gt;</p>\n");
});

check("inline raw HTML is shown as its source text", () => {
  assert.equal(marked.parse("a <kbd>Ctrl</kbd> b"), "<p>a &lt;kbd&gt;Ctrl&lt;/kbd&gt; b</p>\n");
});

check("raw-block text is shown as its source text", () => {
  assert.equal(marked.parse("x <code> <img/src=x onerror=alert(1)>"),
    "<p>x &lt;code&gt; &lt;img/src=x onerror=alert(1)&gt;</p>\n");
});

check("raw HTML in a plan segment is shown as text", () => {
  assert.equal(renderers.plan("<details>y</details>"), "<p>&lt;details&gt;y&lt;/details&gt;</p>\n");
});

// ── Ordinary markdown is unaffected ──────────────────────────────────────

check("inline markdown, links and autolinks still render", () => {
  assert.equal(marked.parse("**b** _i_ `c` [l](https://x.y) <https://a.b> & 1 < 2"),
    '<p><strong>b</strong> <em>i</em> <code>c</code> <a href="https://x.y">l</a> ' +
    '<a href="https://a.b">https://a.b</a> &amp; 1 &lt; 2</p>\n');
});

// The file preview (#39) claims clicks on file links: a Windows drive path
// and a bare `name.ext:N`, which `new URL` reads as schemes, stay links.
check("drive-letter and bare file:line links render as anchors", () => {
  assert.equal(marked.parse("[a](C:/proj/a.rs#L3)"), '<p><a href="C:/proj/a.rs#L3">a</a></p>\n');
  assert.equal(marked.parse("[m](main.rs:12)"), '<p><a href="main.rs:12">m</a></p>\n');
  assert.equal(marked.parse("[m](main.rs:12-20)"), '<p><a href="main.rs:12-20">m</a></p>\n');
  // Other scheme-shaped hrefs still render as text.
  assert.equal(marked.parse("[x](vscode:open)"), "<p>x</p>\n");
  assert.equal(marked.parse("[x](C:relative.rs)"), "<p>x</p>\n");
});

check("HTML inside a code span stays escaped code", () => {
  assert.equal(marked.parse("use `<img onerror=x>` here"), "<p>use <code>&lt;img onerror=x&gt;</code> here</p>\n");
});

check("fenced code is highlighted and escaped", () => {
  const html = marked.parse('```js\nconst a = "<b>";\n```');
  assert.match(html, /^<pre class="code-block copy-host"><code class="hljs language-js"><span class="hljs-keyword">const<\/span>/);
  assert.ok(html.includes("&lt;b&gt;"), html);
});

// The copy button (ui/copy-button.jsx) copies the block's <code> textContent,
// so that text must be the fence content exactly: highlight.js may only add
// tags around it, and the button must sit outside the <code>.
const textOf = (html) => html.replace(/<[^>]*>/g, "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&amp;/g, "&");
const diagram = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 275" width="100%">\n' +
  '<text>master · integración &amp; ramas</text>\n</svg>';
for (const md of [diagram, ctx.OMP_MARKDOWN.fenceCode(diagram, "svg")]) {
  check("chat shows a diagram between paragraphs and preserves copyable source", () => {
    const html = renderers.chat(`before\n${md}\nafter`);
    assert.match(html, /^<p>before<\/p>/);
    assert.match(html, /<p>after<\/p>\s*$/);
    assert.equal(decodeURIComponent(/src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)[1]), diagram);
    assert.equal(textOf(/<code[^>]*>([\s\S]*?)<\/code>/.exec(html)[1]), diagram);
    assert.ok(!renderers.parse(md).includes("<img"));
  });
}
check("standalone SVG includes the outer close, not ends of nested tags or XML text", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" data-label=">">
<!-- literal
</svg>
-->
<svg width="2"><rect width="1" height="1"/></svg>
<svg/>
<text><![CDATA[
</svg>
]]></text>
</svg >`;
  const html = renderers.chat(`${svg}\n\n**after**`);
  const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
  assert.ok(src, html);
  assert.equal(decodeURIComponent(src), svg);
  assert.equal(textOf(/<code[^>]*>([\s\S]*?)<\/code>/.exec(html)[1]), svg);
  assert.match(html, /<p><strong>after<\/strong><\/p>\s*$/);
  const unfinished = svg.replace("</svg >", "<svg/>");
  assert.doesNotMatch(renderers.chat(unfinished), /<img\b/);
});

check("a self-closing SVG is a complete standalone block", () => {
  const svg = '<svg width="1" height="1"/>';
  const html = renderers.chat(`${svg}\n\nnext`);
  const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
  assert.ok(src, html);
  assert.equal(decodeURIComponent(src), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  assert.match(html, /<p>next<\/p>\s*$/);
});

check("SVG content stays inside the image URL and escaped code", () => {
  const svg = `<svg onload="alert(1)"><script>alert(2)</script><text>'"&amp;</text></svg>`;
  const html = renderers.chat(svg);
  assert.deepEqual(liveMarkup(html), []);
  assert.match(decodeURIComponent(html), /<svg xmlns="http:\/\/www.w3.org\/2000\/svg" onload=/);
});
check("unfinished SVG, inline code and other fences remain source", () => {
  for (const md of [diagram.slice(0, -6), "`<svg></svg>`", ctx.OMP_MARKDOWN.fenceCode(diagram, "xml")]) {
    assert.ok(!renderers.chat(md).includes("<img"));
  }
});

check("fenced SVG rejects unclosed nested SVG, multiple roots and trailing content", () => {
  for (const bad of [
    "<svg><svg></svg>",
    "<svg></svg><svg></svg>",
    "<svg/> trailing",
  ]) {
    const html = renderers.chat(ctx.OMP_MARKDOWN.fenceCode(bad, "svg"));
    assert.doesNotMatch(html, /<img\b/, bad);
    assert.match(html, /<pre class="code-block copy-host">/, bad);
  }
});

check("non-SVG tag starting with <svg neither splits paragraphs nor hides a following SVG", () => {
  const md = 'before\n<svg-icon/>\n<svg width="1" height="1"><rect/></svg>';
  const html = renderers.chat(md);
  assert.match(html, /^<p>before\n&lt;svg-icon\/&gt;<\/p>/);
  assert.match(html, /<button type="button" class="md-svg"><img alt="SVG" src="data:image\/svg\+xml;charset=utf-8,/);
});

check("malformed SVG closing tag renders as escaped HTML text", () => {
  const html = renderers.chat("<svg></svg/>");
  assert.doesNotMatch(html, /<img\b/);
  assert.doesNotMatch(html, /<pre\b/);
  assert.equal(html, "<p>&lt;svg&gt;&lt;/svg/&gt;</p>\n");
});

check("xmlns inside a quoted attribute value does not suppress xmlns injection", () => {
  const svg = '<svg data-note=" xmlns=1" width="10" height="10"><rect/></svg>';
  const html = renderers.chat(svg);
  const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
  assert.ok(src, html);
  assert.equal(
    decodeURIComponent(src),
    '<svg xmlns="http://www.w3.org/2000/svg" data-note=" xmlns=1" width="10" height="10"><rect/></svg>',
  );
});

check("lone UTF-16 surrogate in fenced SVG falls back to a code block without throwing", () => {
  const md = `before\n\n\`\`\`svg\n<svg><text>\uD800</text></svg>\n\`\`\`\n\nafter`;
  const html = renderers.chat(md);
  assert.match(html, /^<p>before<\/p>/);
  assert.match(html, /<pre class="code-block copy-host">/);
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /<p>after<\/p>\s*$/);
});

check("unclosed tag with long name without whitespace does not backtrack quadratically", () => {
  const t0 = performance.now();
  const html = renderers.chat("<svg><" + "a".repeat(80000));
  const elapsed = performance.now() - t0;
  assert.doesNotMatch(html, /<img\b/);
  assert.ok(elapsed < 150, `expected linear scan, took ${elapsed.toFixed(1)}ms`);
});

check("non-ASCII XML element names inside fenced SVG still preview", () => {
  const html = renderers.chat(ctx.OMP_MARKDOWN.fenceCode("<svg><é/></svg>", "svg"));
  assert.match(html, /<button type="button" class="md-svg"><img alt="SVG" src="data:image\/svg\+xml;charset=utf-8,/);
});

check("svgBlock stays linear on repeated unclosed SVGs, prose, and rejected <svg> candidates", () => {
  for (const [label, md] of [
    ["unclosed", "<svg>\n\n".repeat(8000)],
    ["prose", "word word word word word word\n\n".repeat(10000)],
    ["svg-icon", "a\n<svg-icon/>\n\n".repeat(20000)],
    ["open", "x\n<svg \n".repeat(8000)],
    ["trail", "x\n<svg/> y\n".repeat(8000)],
    ["split-unclosed", "x\n# h\n".repeat(1000) + "x\n" + "<svg>\n".repeat(1000)],
  ]) {
    const t0 = performance.now();
    renderers.chat(md);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 400, `${label}: expected linear scan, took ${elapsed.toFixed(1)}ms`);
  }
  assert.match(renderers.chat("a\n\n<svg/>"), /^<p>a<\/p>\s*<button type="button" class="md-svg">/);
  assert.match(renderers.chat("- x\n<svg/>"), /<li>x<button type="button" class="md-svg">/);
  assert.match(renderers.chat('a\n<svg/> y\n<svg width="1"/>'), /^<p>a\n&lt;svg\/&gt; y<\/p>\s*<button type="button" class="md-svg">/);
  const nested = (n) => "<svg>".repeat(n) + "</svg>".repeat(n);
  assert.match(renderers.chat(ctx.OMP_MARKDOWN.fenceCode(nested(64), "svg")), /<img\b/);
  assert.doesNotMatch(renderers.chat(ctx.OMP_MARKDOWN.fenceCode(nested(65), "svg")), /<img\b/);
});

check("SVG preview rejects <use> elements in bare and fenced SVGs", () => {
  const cases = [
    '<svg><defs><rect id="a" width="1" height="1"/></defs><use href="#a"/></svg>',
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><defs><rect id="a"/></defs><use xlink:href="#a"/></svg>',
    '<svg><defs><rect id="a"/></defs><use href="#a"></use></svg>',
    '<svg xmlns:s="http://www.w3.org/2000/svg"><defs><rect id="a"/></defs><s:use href="#a"/></svg>',
    '<svg><defs><rect id="a"/></defs><USE href="#a"/></svg>',
    '<svg><svg><defs><rect id="a"/></defs><use href="#a"/></svg></svg>',
    '<svg><defs><g id="a"><rect width="1" height="1"/></g><g id="b"><use href="#a"/><use href="#a"/></g><g id="c"><use href="#b"/><use href="#b"/></g></defs><use href="#c"/></svg>',
  ];
  for (const svg of cases) {
    for (const md of [svg, ctx.OMP_MARKDOWN.fenceCode(svg, "svg")]) {
      const html = renderers.chat(md);
      assert.match(html, /<pre class="code-block copy-host">/, md);
      assert.doesNotMatch(html, /<img\b/, md);
      assert.doesNotMatch(html, /<button\b[^>]*class="md-svg"/, md);
      assert.doesNotMatch(html, /<details\b/, md);
    }
  }
});

check("SVG preview allows comments, CDATA, text, attributes and non-use tags containing 'use'", () => {
  const benign = [
    '<svg><!-- <use href="#a"/> --><rect/></svg>',
    '<svg><![CDATA[<use href="#a"/>]]><rect/></svg>',
    '<svg><text>use</text></svg>',
    '<svg><g id="use" class="use"><rect/></g></svg>',
    '<svg><user/><house/><reuse/><use-case/></svg>',
  ];
  for (const svg of benign) {
    for (const md of [svg, ctx.OMP_MARKDOWN.fenceCode(svg, "svg")]) {
      const html = renderers.chat(md);
      assert.match(html, /<button type="button" class="md-svg"><img alt="SVG" src="data:image\/svg\+xml;charset=utf-8,/, md);
    }
  }
});

const FENCE = 'const a = "<b>" && b < c;\n\n\tif (x) {\n    return `${a}&amp;`;\n\t}\n// trailing  spaces  ';
for (const [mode, render] of Object.entries(renderers)) {
  for (const lang of ["js", "", "not-a-language"]) {
    check(`code block (${mode}, lang "${lang}") carries one copy button and copies the fence verbatim`, () => {
      const html = render("```" + lang + "\n" + FENCE + "\n```");
      const code = /<code class="hljs[^"]*">([\s\S]*)<\/code>/.exec(html);
      assert.ok(code, html);
      assert.equal(textOf(code[1]), FENCE);
      assert.equal(html.match(/<button /g)?.length, 1, html);
      assert.match(html, /<\/code><button class="copy-btn is-floating" type="button" aria-label="Copy code" title="Copy code"><\/button><\/pre>/);
    });
  }
}

check("fenceCode: content with its own fences stays one code block", () => {
  const body = "x\n```\n<img src=x onerror=alert(1)>\n````\ny";
  const html = marked.parse(ctx.OMP_MARKDOWN.fenceCode(body, "diff"));
  assert.equal(html.match(/<pre[ >]/g)?.length, 1, html);
  assert.ok(!html.includes("<img"), html);
  const code = /<code class="hljs[^"]*">([\s\S]*)<\/code>/.exec(html);
  assert.equal(textOf(code[1]), body);
});

check("a copy button in the input renders as text, not as a button", () => {
  const md = 'a <button class="copy-btn is-floating" type="button"></button> b';
  for (const render of Object.values(renderers)) assert.ok(!render(md).includes("<button"), render(md));
});

check("query-string links keep legacy-looking & sequences literal", () => {
  assert.equal(marked.parse("[pay](https://x.test/c?amount=10&currency=USD)"),
    '<p><a href="https://x.test/c?amount=10&amp;currency=USD">pay</a></p>\n');
});

check("mailto links survive the scheme check", () => {
  assert.equal(marked.parse("[m](mailto:a@b.c)"), '<p><a href="mailto:a@b.c">m</a></p>\n');
});

// Render one MarkdownContent instance with the project's JSX transform and
// drive its DOM handlers; the lightbox itself is outside this component.
const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
const markdownJSX = Babel.transform(load("design/ui/markdown.jsx"), { presets: ["react"] }).code;
function mountMarkdown(initialText) {
  let text = initialText;
  let thumb = null;
  const setThumb = (next) => { thumb = next; };
  let followedLink;
  const hooks = [];
  let slot = 0;
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const memo = (compute, deps) => {
    const i = slot++;
    if (!hooks[i] || !sameDeps(hooks[i].deps, deps)) hooks[i] = { deps, value: compute() };
    return hooks[i].value;
  };
  const ImageLightbox = () => {};
  const win = { marked, copyCodeBlockClick() {} };
  const React = {
    createContext: () => null,
    useContext: () => (event) => { followedLink = event.target.href; },
    useCallback: (fn, deps) => memo(() => fn, deps),
    useMemo: (fn, deps) => memo(fn, deps),
    useState: () => [thumb, setThumb],
    Fragment: Symbol(),
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  vm.runInNewContext(markdownJSX, { window: win, React, ImageLightbox });
  const render = (nextText = text) => { text = nextText; slot = 0; return win.MarkdownContent({ text }).children; };
  return { render, ImageLightbox, followedLink: () => followedLink };
}

function svgThumbnail(naturalWidth) {
  const source = { open: false };
  const button = { hidden: false, nextElementSibling: source };
  const img = {
    naturalWidth,
    src: "data:image/svg+xml,%3Csvg%2F%3E",
    isConnected: true,
    closest: (selector) => selector === "button.md-svg" ? button : null,
  };
  button.firstElementChild = img;
  return { img, button, source };
}

check("a pending SVG does not open the lightbox; after decode it opens and can close", () => {
  const chat = mountMarkdown(diagram);
  assert.match(chat.render()[0].props.dangerouslySetInnerHTML.__html, /<button type="button" class="md-svg">/);
  const { img } = svgThumbnail(0);
  chat.render()[0].props.onClick({ target: img });
  assert.equal(chat.render()[1], null);
  img.naturalWidth = 640;
  chat.render()[0].props.onClick({ target: img });
  const viewer = chat.render()[1];
  assert.equal(viewer.type, chat.ImageLightbox);
  assert.equal(viewer.props.images[0], img.src);
  assert.equal(viewer.props.thumbFor(), img);
  img.isConnected = false;
  assert.equal(viewer.props.thumbFor(), null);
  const next = chat.render(diagram + "\n\nmore");
  assert.match(next[0].props.dangerouslySetInnerHTML.__html, /<p>more<\/p>/);
  const nextViewer = next[1];
  assert.equal(nextViewer.props.images, viewer.props.images);
  assert.equal(nextViewer.props.onClose, viewer.props.onClose);
  assert.equal(nextViewer.props.thumbFor, viewer.props.thumbFor);
  viewer.props.onClose();
  assert.equal(chat.render()[1], null);
});

check("an SVG decode error hides the preview and reveals its source", () => {
  const chat = mountMarkdown(diagram);
  const { img, button, source } = svgThumbnail(0);
  chat.render()[0].props.onErrorCapture({ target: img });
  assert.equal(button.hidden, true);
  assert.equal(source.open, true);
});

check("Markdown handlers tolerate targets without closest and buttons without nextElementSibling", () => {
  const chat = mountMarkdown(diagram);
  const { onClick, onErrorCapture } = chat.render()[0].props;
  onClick({ target: { href: "https://example.test/raw" } });
  assert.equal(chat.followedLink(), "https://example.test/raw");
  onErrorCapture({ target: {} });
  const orphanButton = { hidden: false, nextElementSibling: null };
  onErrorCapture({ target: { closest: () => orphanButton } });
  assert.equal(orphanButton.hidden, true);
});

check("Markdown links still reach the link handler", () => {
  const chat = mountMarkdown("[docs](https://example.test/)");
  chat.render()[0].props.onClick({ target: { href: "https://example.test/", closest: () => null } });
  assert.equal(chat.followedLink(), "https://example.test/");
});

console.log(`markdown: ${passed} checks passed`);
