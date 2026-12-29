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

// Project JSX transform + minimal React stub for MarkdownContent, AnnotablePlan
// and ImageLightbox, also used to load the real segmentPlan for renderers.plan.
const Babel = createRequire(import.meta.url)(join(root, "src/babel.min.js"));
const markdownJSX = Babel.transform(load("design/ui/markdown.jsx"), { presets: ["react"] }).code;
const planJSX = Babel.transform(load("design/ui/plan-annotations.jsx"), { presets: ["react"] }).code;
const lightboxJSX = Babel.transform(load("design/chat/image-lightbox.jsx"), { presets: ["react"] }).code;

function createReactStub(onFollowLink) {
  const hooks = [];
  let slot = 0;
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const memo = (compute, deps) => {
    const i = slot++;
    if (!hooks[i] || !sameDeps(hooks[i].deps, deps)) hooks[i] = { deps, value: compute() };
    return hooks[i].value;
  };
  const React = {
    createContext: () => null,
    useContext: () => (event) => onFollowLink?.(event.target.href),
    useCallback: (fn, deps) => memo(() => fn, deps),
    useMemo: (fn, deps) => memo(fn, deps),
    useState: (init) => {
      const i = slot++;
      if (!hooks[i]) hooks[i] = { value: typeof init === "function" ? init() : init };
      return [hooks[i].value, (next) => { hooks[i].value = typeof next === "function" ? next(hooks[i].value) : next; }];
    },
    useRef: (init) => {
      const i = slot++;
      if (!hooks[i]) hooks[i] = { value: { current: init } };
      return hooks[i].value;
    },
    useEffect: () => {},
    useLayoutEffect: () => {},
    useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
    Fragment: Symbol(),
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  return { React, resetSlot: () => { slot = 0; } };
}

function mount(kind, initialText = "", initialStreaming = false) {
  let text = initialText;
  let streaming = initialStreaming;
  let followedLink;
  const { React, resetSlot } = createReactStub((href) => { followedLink = href; });
  const ImageLightbox = () => {};
  const stub = () => {};
  const sandbox = {
    marked,
    copyCodeBlockClick() {},
    React,
    ImageLightbox,
    OMP_I18N: { useLocale: () => "en" },
    OMP_TR: (s) => s,
    ...(kind === "plan" ? { Icon: stub, TOOL_META: {}, Sparkline: stub, TokenGauge: stub, ActivityRadar: stub } : {}),
  };
  sandbox.window = sandbox;
  const vmCtx = vm.createContext(sandbox);
  vm.runInContext(markdownJSX, vmCtx);
  if (kind === "plan") vm.runInContext(planJSX, vmCtx);
  const render = (nextText = text, nextStreaming = streaming) => {
    text = nextText;
    streaming = nextStreaming;
    resetSlot();
    return (kind === "plan"
      ? sandbox.AnnotablePlan({ text, annotations: {}, onAnnotate: () => {} })
      : sandbox.MarkdownContent({ text, streaming })).children;
  };
  return { render, segmentPlan: sandbox.segmentPlan, ImageLightbox, followedLink: () => followedLink };
}

// The two ways the app renders markdown: MarkdownContent (ui/markdown.jsx)
// and one top-level token at a time (segmentPlan, ui/plan-annotations.jsx).
const { segmentPlan: realSegmentPlan } = mount("plan");
const renderers = {
  parse: (md) => marked.parse(md),
  chat: (md) => marked.parse(md, { svgPreview: true }),
  plan: (md) => realSegmentPlan(md).map((b) => b.html).join(""),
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
const SVG_BTN = '<button type="button" class="md-svg" aria-label="Enlarge SVG diagram">';
const SVG_IMG = SVG_BTN + '<img alt="SVG" src="data:image/svg+xml;charset=utf-8,';
for (const md of [diagram, ctx.OMP_MARKDOWN.fenceCode(diagram, "svg")]) {
  check("chat shows a diagram between paragraphs and preserves copyable source", () => {
    const html = renderers.chat(`before\n${md}\nafter`);
    assert.match(html, /^<p>before<\/p>/);
    assert.match(html, /<p>after<\/p>\s*$/);
    assert.ok(html.includes(SVG_BTN), html);
    assert.ok(html.includes("<details><summary>SVG source</summary>"), html);
    assert.equal(decodeURIComponent(/src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)[1]), diagram);
    assert.equal(textOf(/<code[^>]*>([\s\S]*?)<\/code>/.exec(html)[1]), diagram);
    assert.ok(!renderers.parse(md).includes("<img"));
  });
}

check("svgPreview off keeps bare SVG and paragraph-followed SVG as escaped paragraphs", () => {
  assert.equal(
    renderers.parse(diagram),
    '<p>&lt;svg xmlns=&quot;http://www.w3.org/2000/svg&quot; viewBox=&quot;0 0 640 275&quot; width=&quot;100%&quot;&gt;\n' +
      '&lt;text&gt;master · integración &amp;amp; ramas&lt;/text&gt;\n&lt;/svg&gt;</p>\n',
  );
  assert.equal(
    renderers.parse("before\n<svg><rect/></svg>"),
    "<p>before\n&lt;svg&gt;&lt;rect/&gt;&lt;/svg&gt;</p>\n",
  );
});

check("fenced SVG with XML declaration and comments previews while keeping verbatim source", () => {
  const prologSvg = '<?xml version="1.0" encoding="UTF-8"?>\n<!-- diagram comment -->\n<svg viewBox="0 0 10 10"><rect/></svg>';
  const html = renderers.chat(ctx.OMP_MARKDOWN.fenceCode(prologSvg, "svg"));
  const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
  assert.ok(src, html);
  assert.equal(
    decodeURIComponent(src),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect/></svg>',
  );
  assert.equal(textOf(/<code[^>]*>([\s\S]*?)<\/code>/.exec(html)[1]), prologSvg);
  const doctypeSvg = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg><rect/></svg>';
  assert.doesNotMatch(renderers.chat(ctx.OMP_MARKDOWN.fenceCode(doctypeSvg, "svg")), /<img\b/);
});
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
  assert.ok(html.includes(SVG_IMG), html);
});

check("malformed SVG closing tag renders as escaped HTML text", () => {
  const html = renderers.chat("<svg></svg/>");
  assert.doesNotMatch(html, /<img\b/);
  assert.doesNotMatch(html, /<pre\b/);
  assert.equal(html, "<p>&lt;svg&gt;&lt;/svg/&gt;</p>\n");
});

check("xmlns inside a quoted attribute value does not suppress xmlns injection", () => {
  for (const svg of [
    '<svg data-note=" xmlns=1" width="10" height="10"><rect/></svg>',
    "<svg data-note=' xmlns=1'><rect/></svg>",
  ]) {
    const html = renderers.chat(svg);
    const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
    assert.ok(src, svg);
    assert.equal(
      decodeURIComponent(src),
      svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"'),
    );
  }
});

check("lone UTF-16 surrogate in fenced SVG falls back to a code block without throwing", () => {
  const md = `before\n\n\`\`\`svg\n<svg><text>\uD800</text></svg>\n\`\`\`\n\nafter`;
  const html = renderers.chat(md);
  assert.match(html, /^<p>before<\/p>/);
  assert.match(html, /<pre class="code-block copy-host">/);
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /<p>after<\/p>\s*$/);
});

function assertLinear(label, build, n, run = renderers.chat) {
  run(build(Math.max(1, n >> 2)));
  const t0 = performance.now();
  run(build(n));
  const t1 = performance.now() - t0;
  const t2 = performance.now();
  const out = run(build(n * 4));
  const t4 = performance.now() - t2;
  assert.ok(t4 < Math.max(250, t1 * 12) && t4 < 2500,
    `${label}: expected linear scan, t(N)=${t1.toFixed(1)}ms t(4N)=${t4.toFixed(1)}ms`);
  return out;
}

check("unclosed tag with long name without whitespace does not backtrack quadratically", () => {
  const html = assertLinear("long-tag", (k) => "<svg><" + "a".repeat(k), 20000);
  assert.doesNotMatch(html, /<img\b/);
});

check("non-ASCII XML element names inside fenced SVG still preview", () => {
  const html = renderers.chat(ctx.OMP_MARKDOWN.fenceCode("<svg><é/></svg>", "svg"));
  assert.ok(html.includes(SVG_IMG), html);
});

check("svgBlock stays linear on repeated unclosed SVGs, prose, and rejected <svg> candidates", () => {
  for (const [label, build, n] of [
    ["unclosed", (k) => "<svg>\n\n".repeat(k), 2000],
    ["unclosed-comment", (k) => "<svg><!--\n\n".repeat(k), 14000],
    ["eof-comment-close", (k) => "<svg><!--\n\n".repeat(k) + "-->", 14000],
    ["unclosed-cdata", (k) => "<svg><![CDATA[\n\n".repeat(k), 16000],
    ["unclosed-pi", (k) => "<svg><?\n\n".repeat(k), 14000],
    ["tag-tail", (k) => "<svg><!--\n\n".repeat(k) + "-->" + "<a/>".repeat(k * 3), 2000],
    ["comment-hidden", (k) => "<svg>--><!--\n\n".repeat(k), 4000],
    ["quote-hidden", (k) => '<svg>"/><a b="\n\n'.repeat(k), 4000],
    ["prose", (k) => "word word word word word word\n\n".repeat(k), 10000],
    ["dense-hr", (k) => "some text line here\n***\n".repeat(k), 12000],
    ["para-svg-repeat", (k) => "a\n<svg/>\n".repeat(k), 4000],
    ["svg-icon", (k) => "a\n<svg-icon/>\n\n".repeat(k), 5000],
    ["open", (k) => "x\n<svg \n".repeat(k), 2000],
    ["trail", (k) => "x\n<svg/> y\n".repeat(k), 2000],
    ["split-unclosed", (k) => "x\n# h\n".repeat(k) + "x\n" + "<svg>\n".repeat(k), 1000],
  ]) {
    assertLinear(label, build, n);
  }
  assertLinear(
    "para-unclosed-comment",
    (k) => "x\n<svg><!--\n".repeat(k),
    12000,
    (src) => new marked.Lexer({ ...marked.defaults, svgPreview: true }).blockTokens(src, []),
  );
  // Lazy-continuation blockquote reusing its token array across chunks still previews a later SVG.
  const reusedQuote = renderers.chat(
    "> <svg><!-- never closed" + " pad".repeat(20) + "\nlazy\n> <svg><!-- ok --><rect/></svg>",
  );
  assert.ok(reusedQuote.includes(SVG_IMG), reusedQuote);
  // Long paragraphs across the 256-char window boundary with `\n<svg\n...>` still split and preview.
  for (const pad of [251, 256, 300]) {
    const longPara = renderers.chat("a".repeat(pad) + "\n<svg\nwidth='1'><rect/></svg>");
    assert.match(longPara, new RegExp(`^<p>${"a".repeat(pad)}</p>\\s*` + SVG_BTN));
  }
  assert.match(renderers.chat("a\n\n<svg/>"), new RegExp("^<p>a</p>\\s*" + SVG_BTN));
  assert.ok(renderers.chat("- x\n<svg/>").includes(`<li>x${SVG_BTN}`));
  assert.match(renderers.chat('a\n<svg/> y\n<svg width="1"/>'), new RegExp("^<p>a\\n&lt;svg/&gt; y</p>\\s*" + SVG_BTN));
  const nested = (n) => "<svg>".repeat(n) + "</svg>".repeat(n);
  assert.match(renderers.chat(ctx.OMP_MARKDOWN.fenceCode(nested(64), "svg")), /<img\b/);
  assert.doesNotMatch(renderers.chat(ctx.OMP_MARKDOWN.fenceCode(nested(65), "svg")), /<img\b/);
});

check("svgBlock failed-scan budget preserves previews within budget and leaves fenced SVGs working once spent", () => {
  const pad = "prose words here ".repeat(150) + "\n\n";
  const good = "<svg><rect/></svg>";
  const fenced = ctx.OMP_MARKDOWN.fenceCode(good, "svg");
  // Failed openings within budget (~30 KB) do not suppress a following bare SVG.
  assert.ok(renderers.chat(("<svg>\n\n" + pad).repeat(12) + good).includes(SVG_IMG));
  // Valid bare SVGs (~200 KB) do not consume the failed-scan budget.
  assert.equal(renderers.chat((good + "\n\n" + pad).repeat(80)).split(SVG_IMG).length, 81);
  // Once failed scans exhaust the 4e6 budget, later bare SVGs stay text while fenced ones still preview.
  const exhausted = ("<svg>\n\n" + pad).repeat(80);
  assert.ok(!renderers.chat(exhausted + good).includes(SVG_IMG));
  assert.ok(renderers.chat(exhausted + fenced).includes(SVG_IMG));
});

check("SVG preview rejects <use> elements in bare and fenced SVGs", () => {
  const cases = [
    '<svg><defs><rect id="a" width="1" height="1"/></defs><use href="#a"/></svg>',
    '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><defs><rect id="a"/></defs><use xlink:href="#a"/></svg>',
    '<svg><defs><rect id="a"/></defs><use href="#a"></use></svg>',
    '<svg xmlns:s="http://www.w3.org/2000/svg"><defs><rect id="a"/></defs><s:use href="#a"/></svg>',
    '<svg xmlns:a\u1680="http://www.w3.org/2000/svg"><defs><rect id="a"/></defs><a\u1680:use href="#a"/></svg>',
    '<svg xmlns:a\uFEFF="http://www.w3.org/2000/svg"><defs><rect id="a"/></defs><a\uFEFF:use href="#a"/></svg>',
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
      assert.ok(html.includes(SVG_IMG), md);
    }
  }
});

check("SVG parser handles single-quoted />, in-SVG PI, trailing spaces, fence info/case, and xmlns variants", () => {
  // Single-quoted `/>` inside attribute must not self-close the root tag
  const sq = "<svg data-label='/>'><rect/></svg>";
  assert.ok(renderers.chat(sq).includes(SVG_IMG), sq);
  // In-SVG processing instruction
  const pi = "<svg><?pi ?><rect/></svg>";
  assert.ok(renderers.chat(pi).includes(SVG_IMG), pi);
  // Trailing horizontal spaces after </svg> on a bare block
  const trailing = renderers.chat("<svg><rect/></svg>   \n\nafter");
  assert.ok(trailing.includes(SVG_IMG), trailing);
  assert.match(trailing, /<p>after<\/p>\s*$/);
  // Uppercase SVG fence and info string after svg fence
  for (const lang of ["SVG", 'svg title="x"']) {
    const fenced = renderers.chat(`\`\`\`${lang}\n<svg><rect/></svg>\n\`\`\``);
    assert.ok(fenced.includes(SVG_IMG), lang);
  }
  // Spaced and single-quoted xmlns do not double-inject xmlns
  for (const raw of [
    '<svg xmlns = "http://www.w3.org/2000/svg"><rect/></svg>',
    "<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>",
  ]) {
    const html = renderers.chat(raw);
    const src = /src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/.exec(html)?.[1];
    assert.ok(src, raw);
    assert.equal(decodeURIComponent(src), raw);
  }
});

check("SVG labels fall back to English without OMP_TR, localize with i18n-zh, escape HTML, and update on locale change", () => {
  // Without OMP_TR (e.g. phone page): English fallback
  assert.equal(ctx.OMP_TR, undefined);
  const enHtml = renderers.chat(diagram);
  assert.ok(enHtml.includes('aria-label="Enlarge SVG diagram"'), enHtml);
  assert.ok(enHtml.includes("<details><summary>SVG source</summary>"), enHtml);

  // With real i18n.js + i18n-zh.js + MarkdownContent & AnnotablePlan
  const { React, resetSlot } = createReactStub();
  const stub = () => {};
  const i18nCtx = vm.createContext({
    document,
    console,
    URL,
    navigator: { language: "en-US" },
    localStorage: { getItem: () => null },
    React,
    ImageLightbox: stub,
    copyCodeBlockClick: stub,
    Icon: stub,
    TOOL_META: {},
    Sparkline: stub,
    TokenGauge: stub,
    ActivityRadar: stub,
  });
  i18nCtx.window = i18nCtx;
  for (const f of ["app/i18n.js", "app/i18n-zh.js", "marked.min.js", "highlight.min.js", "app/marked-setup.js"]) {
    vm.runInContext(load(f), i18nCtx, { filename: f });
  }
  vm.runInContext(markdownJSX, i18nCtx);
  vm.runInContext(planJSX, i18nCtx);

  // MarkdownContent recomputes SVG labels when locale changes en -> zh with same text prop
  resetSlot();
  const mdEn = i18nCtx.MarkdownContent({ text: diagram, streaming: false }).children[0].props.dangerouslySetInnerHTML.__html;
  assert.ok(mdEn.includes('aria-label="Enlarge SVG diagram"'), mdEn);
  assert.ok(mdEn.includes("<details><summary>SVG source</summary>"), mdEn);

  i18nCtx.OMP_I18N.set("zh");
  resetSlot();
  const mdZh = i18nCtx.MarkdownContent({ text: diagram, streaming: false }).children[0].props.dangerouslySetInnerHTML.__html;
  assert.ok(mdZh.includes('aria-label="放大 SVG 图表"'), mdZh);
  assert.ok(mdZh.includes("<details><summary>SVG 源码</summary>"), mdZh);

  // AnnotablePlan recomputes SVG labels when locale changes en -> zh with same text prop
  const planHooks = createReactStub();
  i18nCtx.React = planHooks.React;
  i18nCtx.OMP_I18N.set("en");
  planHooks.resetSlot();
  const planEn = i18nCtx.AnnotablePlan({ text: diagram, annotations: {}, onAnnotate: stub }).children[0][0].children[0].props.dangerouslySetInnerHTML.__html;
  assert.ok(planEn.includes('aria-label="Enlarge SVG diagram"'), planEn);
  assert.ok(planEn.includes("<details><summary>SVG source</summary>"), planEn);

  i18nCtx.OMP_I18N.set("zh");
  planHooks.resetSlot();
  const planZh = i18nCtx.AnnotablePlan({ text: diagram, annotations: {}, onAnnotate: stub }).children[0][0].children[0].props.dangerouslySetInnerHTML.__html;
  assert.ok(planZh.includes('aria-label="放大 SVG 图表"'), planZh);
  assert.ok(planZh.includes("<details><summary>SVG 源码</summary>"), planZh);

  // HTML-special characters in a translation are escaped in aria-label and <summary>
  i18nCtx.OMP_I18N.add("xx", {
    "Enlarge SVG diagram": 'Enlarge "A" & <B>',
    "SVG source": "<b>src & '1'</b>",
  });
  i18nCtx.OMP_I18N.set("xx");
  const escapedHtml = i18nCtx.marked.parse(diagram, { svgPreview: true });
  assert.ok(escapedHtml.includes('aria-label="Enlarge &quot;A&quot; &amp; &lt;B&gt;"'), escapedHtml);
  assert.ok(escapedHtml.includes("<details><summary>&lt;b&gt;src &amp; &#39;1&#39;&lt;/b&gt;</summary>"), escapedHtml);
  assert.deepEqual(liveMarkup(escapedHtml), [], escapedHtml);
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
  const chat = mount("markdown", diagram);
  assert.ok(chat.render()[0].props.dangerouslySetInnerHTML.__html.includes(SVG_BTN));
  const { img } = svgThumbnail(0);
  chat.render()[0].props.onClick({ target: img });
  assert.equal(chat.render()[1], null);
  img.naturalWidth = 640;
  chat.render()[0].props.onClick({ target: img });
  const viewer = chat.render()[1];
  assert.equal(viewer.type, chat.ImageLightbox);
  assert.equal(viewer.props.images[0], img.src);
  assert.equal(viewer.props.label, "SVG diagram");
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

check("MarkdownContent suppresses SVG preview while streaming and enables it when done", () => {
  const chat = mount("markdown", diagram, true);
  const streamingHtml = chat.render()[0].props.dangerouslySetInnerHTML.__html;
  assert.doesNotMatch(streamingHtml, /<button[^>]*class="md-svg"/);
  assert.doesNotMatch(streamingHtml, /<img\b/);
  const doneHtml = chat.render(diagram, false)[0].props.dangerouslySetInnerHTML.__html;
  assert.ok(doneHtml.includes(SVG_BTN), doneHtml);
  const { img } = svgThumbnail(320);
  chat.render()[0].props.onClick({ target: img });
  const viewer = chat.render()[1];
  assert.equal(viewer.type, chat.ImageLightbox);
  assert.equal(viewer.props.label, "SVG diagram");
});

check("AnnotablePlan previews SVG blocks, opens lightbox, handles decode errors, and forwards links", () => {
  const plan = mount("plan", `intro\n\n${diagram}\n\n[docs](https://example.test/plan)`);
  const blocks = plan.segmentPlan(`intro\n\n${diagram}`);
  assert.ok(blocks.some((b) => b.html.includes(SVG_BTN)), JSON.stringify(blocks));
  assert.deepEqual(liveMarkup(plan.segmentPlan('<img src=x onerror="alert(1)">')[0].html), []);
  const [blocksEls, initialViewer] = plan.render();
  assert.equal(initialViewer, null);
  const svgBlockBody = blocksEls[1].children[0];
  assert.ok(svgBlockBody.props.dangerouslySetInnerHTML.__html.includes(SVG_BTN));
  const { img, button, source } = svgThumbnail(400);
  svgBlockBody.props.onClick({ target: img });
  const viewer = plan.render()[1];
  assert.equal(viewer.type, plan.ImageLightbox);
  assert.equal(viewer.props.images[0], img.src);
  assert.equal(viewer.props.label, "SVG diagram");
  svgBlockBody.props.onErrorCapture({ target: img });
  assert.equal(button.hidden, true);
  assert.equal(source.open, true);
  svgBlockBody.props.onClick({ target: { href: "https://example.test/plan", closest: () => null } });
  assert.equal(plan.followedLink(), "https://example.test/plan");
});

check("ImageLightbox sets is-vector for SVG images and applies optional label", () => {
  const renderLightbox = (props) => {
    const { React } = createReactStub();
    const sandbox = {
      React,
      ReactDOM: { createPortal: (node) => node },
      document: { body: {} },
      innerWidth: 1000,
      innerHeight: 800,
      Icon: () => {},
      OMP_TR: (s) => s,
      OMP_LIGHTBOX: { fitRect: () => ({ left: 0, top: 0, width: 10, height: 10 }), containRect: () => {}, flipTransform: () => "", stepIndex: () => 0 },
      OMP_IMAGES: { toDataUrl: (x) => x },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(lightboxJSX, sandbox);
    return sandbox.ImageLightbox({ index: 0, onIndex: () => {}, onClose: () => {}, thumbFor: () => null, ...props });
  };
  const svgDialog = renderLightbox({ images: ["data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E"], label: "SVG diagram" });
  assert.equal(svgDialog.props["aria-label"], "SVG diagram");
  assert.match(svgDialog.children[0].props.className, /\bis-vector\b/);
  assert.equal(svgDialog.children[0].props.alt, "SVG diagram");

  const pngDialog = renderLightbox({ images: ["data:image/png;base64,AAAA"] });
  assert.equal(pngDialog.props["aria-label"], "Attached image");
  assert.doesNotMatch(pngDialog.children[0].props.className, /\bis-vector\b/);
  assert.equal(pngDialog.children[0].props.alt, "attached image 1 of 1");
});

check("an SVG decode error hides the preview and reveals its source", () => {
  const chat = mount("markdown", diagram);
  const { img, button, source } = svgThumbnail(0);
  chat.render()[0].props.onErrorCapture({ target: img });
  assert.equal(button.hidden, true);
  assert.equal(source.open, true);
});

check("Markdown handlers tolerate targets without closest and buttons without nextElementSibling", () => {
  const chat = mount("markdown", diagram);
  const { onClick, onErrorCapture } = chat.render()[0].props;
  onClick({ target: { href: "https://example.test/raw" } });
  assert.equal(chat.followedLink(), "https://example.test/raw");
  onErrorCapture({ target: {} });
  const orphanButton = { hidden: false, nextElementSibling: null };
  onErrorCapture({ target: { closest: () => orphanButton } });
  assert.equal(orphanButton.hidden, true);
});

check("Markdown links still reach the link handler", () => {
  const chat = mount("markdown", "[docs](https://example.test/)");
  chat.render()[0].props.onClick({ target: { href: "https://example.test/", closest: () => null } });
  assert.equal(chat.followedLink(), "https://example.test/");
});

console.log(`markdown: ${passed} checks passed`);
