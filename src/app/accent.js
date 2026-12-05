// Accent colour tokens: the `accent` tweak as the four CSS custom
// properties the themes define (styles.css): `--accent`, `--accent-soft`
// (12% alpha: focus rings, xterm selection), `--accent-glow` (45%) and
// `--accent-deep` (darker). The derived values are plain rgba()/hex, not
// color-mix(): xterm reads `--accent-soft` through getPropertyValue, which
// returns a custom property's text uncomputed.
//
// Exposes `window.OMP_ACCENT`; an IIFE (AGENTS.md "IIFE rule").
// app/use-bridge-snapshot.jsx (useThemeEffect) looks it up at call time.
(function () {
  const SOFT_ALPHA = 0.12;
  const GLOW_ALPHA = 0.45;
  // Share of black mixed into `--accent-deep`.
  const DEEP_SHADE = 0.25;

  /** `#rgb` / `#rrggbb` → [r, g, b], null for anything else. */
  function parseHex(color) {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color ?? "").trim());
    if (!m) return null;
    const hex = m[1].length === 3 ? [...m[1]].map(c => c + c).join("") : m[1];
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  }

  const toHex = rgb => `#${rgb.map(v => v.toString(16).padStart(2, "0")).join("")}`;

  /** The four tokens for a hex accent, keyed by property name; null when
   *  `color` is not a hex colour (the caller leaves the theme's own). */
  function accentTokens(color) {
    const rgb = parseHex(color);
    if (!rgb) return null;
    const [r, g, b] = rgb;
    return {
      "--accent": toHex(rgb),
      "--accent-soft": `rgba(${r}, ${g}, ${b}, ${SOFT_ALPHA})`,
      "--accent-glow": `rgba(${r}, ${g}, ${b}, ${GLOW_ALPHA})`,
      "--accent-deep": toHex(rgb.map(v => Math.round(v * (1 - DEEP_SHADE)))),
    };
  }

  /** True when `a` and `b` name the same hex colour (`#ABC` = `#aabbcc`). */
  function sameColor(a, b) {
    const x = parseHex(a);
    const y = parseHex(b);
    return !!x && !!y && x.every((v, i) => v === y[i]);
  }

  /** WCAG relative luminance of a hex colour (0..1), or null. */
  function luminance(rgb) {
    const lin = rgb.map(v => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  /** High-contrast ink (`#ffffff` or `#131313`) for text on `color`, or null. */
  function contrastInk(color) {
    const rgb = parseHex(color);
    if (!rgb) return null;
    const l = luminance(rgb);
    const white = 1.05 / (l + 0.05);
    const dark = (l + 0.05) / (luminance([0x13, 0x13, 0x13]) + 0.05);
    return dark > white ? "#131313" : "#ffffff";
  }

  const TOKEN_NAMES = ["--accent", "--accent-soft", "--accent-glow", "--accent-deep"];

  function applyThemeTokens(root, themeId, accent) {
    root.classList.remove("theme-aurora", "theme-phosphor", "theme-daylight", "theme-ivory", "theme-charcoal");
    root.classList.add(`theme-${themeId}`);
    for (const name of TOKEN_NAMES) root.style.removeProperty(name);
    root.style.removeProperty("--accent-fg");
    const tokens = accent ? accentTokens(accent) : null;
    if (tokens && !sameColor(getComputedStyle(root).getPropertyValue("--accent").trim(), accent)) {
      for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
      const ink = contrastInk(accent);
      if (ink) root.style.setProperty("--accent-fg", ink);
    } else if (accent && !tokens) {
      root.style.setProperty("--accent", accent);
    }
  }

  window.OMP_ACCENT = { TOKEN_NAMES, accentTokens, sameColor, contrastInk, applyThemeTokens };
})();
