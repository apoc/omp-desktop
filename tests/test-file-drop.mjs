#!/usr/bin/env node
// Regression script for src/app/file-drop.js — files dragged onto the window
// as @-mentions: the token omp reads back as exactly the dropped path, the
// draft text edits, and the chip rows that follow the text.
// Run: node tests/test-file-drop.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const win = {};
// eslint-disable-next-line no-new-func
new Function("window", readFileSync(join(root, "src/app/file-drop.js"), "utf8"))(win);
const F = win.OMP_FILE_DROP;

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

// A copy of omp's reader (oh-my-pi packages/coding-agent/src/utils/file-mentions.ts
// `extractFileMentions`; the `@s:` namespace skip is `splitMentionNamespace` in
// src/autocomplete/mentions/parse.ts). The tokens must round-trip through it.
const FILE_MENTION_REGEX = /@(?:"([^"]+)"|'([^']+)'|([^\s@]+))/g;
const LEADING_PUNCTUATION_REGEX = /^[`"'([{<]+/;
const TRAILING_PUNCTUATION_REGEX = /[)\]}>.,;:!?"'`]+$/;
const MENTION_BOUNDARY_REGEX = /[\s([{<"'`]/;
function ompMentions(text) {
  const mentions = new Set();
  for (const match of text.matchAll(FILE_MENTION_REGEX)) {
    const index = match.index ?? 0;
    if (index !== 0 && !MENTION_BOUNDARY_REGEX.test(text[index - 1])) continue;
    const rawPath = match[1] ?? match[2] ?? match[3];
    if (!rawPath) continue;
    const quoted = match[1] !== undefined || match[2] !== undefined;
    const body = quoted ? rawPath.trim() : rawPath.replace(LEADING_PUNCTUATION_REGEX, "");
    if (body.slice(0, Math.max(body.indexOf(":"), 0)).toLowerCase() === "s") continue;
    const cleaned = quoted ? body : body.replace(TRAILING_PUNCTUATION_REGEX, "").trim();
    if (cleaned) mentions.add(cleaned);
  }
  return [...mentions];
}

const roundTrips = [
  "/home/me/a.txt",
  "/home/me/with space/a b.png",
  "/home/me/user@host/file",
  "/home/me/it's here/x",
  '/home/me/say "hi"/x',
  "/home/me/dir/(copy)",
  "/home/me/dir/file.",
  "/home/me/dir/notes,",
  "/home/me/dir/[draft]",
  "/home/me/dir/<tag>",
  "/home/me/a;b:c!d?e",
  "C:\\Users\\me\\Desktop\\report 1.pdf",
  "C:\\Users\\me\\a.txt",
  "\\\\server\\share\\file.txt",
  "relative/x@y",
  "/home/me/日本語/ファイル.txt",
];

check("a token reads back as exactly the dropped path, alone and inside a sentence", () => {
  for (const path of roundTrips) {
    const token = F.mentionToken(path);
    assert.ok(token, path);
    for (const text of [token, `look at ${token}`, `look at ${token} now`, F.appendMentions("see", [token]), `(${token})`]) {
      // `(${token})` puts a closing paren after the token; a bare token ends at it, the
      // trailing-punctuation rule strips it, so the path still reads back.
      assert.deepEqual(ompMentions(text), [path], `${path} in ${JSON.stringify(text)} via ${token}`);
    }
  }
});

check("the token form: bare when the path allows it, double quotes, then single quotes", () => {
  assert.equal(F.mentionToken("/home/me/a.txt"), "@/home/me/a.txt");
  assert.equal(F.mentionToken("C:\\Users\\a.txt"), "@C:\\Users\\a.txt");
  assert.equal(F.mentionToken("/a b/c"), '@"/a b/c"');
  assert.equal(F.mentionToken("/a@b"), '@"/a@b"');
  assert.equal(F.mentionToken("/it's"), '@"/it\'s"');
  assert.equal(F.mentionToken('/say "x"'), "@'/say \"x\"'");
  assert.equal(F.mentionToken("/dir/file."), '@"/dir/file."', "trailing punctuation would be stripped from a bare token");
  assert.equal(F.mentionToken("[x]/a"), '@"[x]/a"', "leading punctuation would be stripped from a bare token");
});

check("a path no token carries is not mentioned", () => {
  assert.equal(F.mentionToken(`/a "b" 'c'`), null, "both quote kinds");
  assert.equal(F.mentionToken(" /lead space"), null, "omp trims a quoted body");
  assert.equal(F.mentionToken("/trail space "), null);
  assert.equal(F.mentionToken(""), null);
  assert.equal(F.mentionToken("S:\\data\\a.txt"), null, "omp skips an `@s:` mention (its secrets namespace)");
  assert.equal(F.mentionToken("s:/a"), null);
  assert.ok(F.mentionToken("C:\\data\\a.txt"), "other drives are fine");
  assert.ok(F.mentionToken("/ss:/a"), "only a leading `s:`");
  // the skipped-path claim holds against omp's reader
  assert.deepEqual(ompMentions("@S:\\data\\a.txt"), []);
});

check("appendMentions: one separating space, none after whitespace, a trailing space", () => {
  assert.equal(F.appendMentions("", ["@a", "@b"]), "@a @b ");
  assert.equal(F.appendMentions("look", ["@a"]), "look @a ");
  assert.equal(F.appendMentions("look ", ["@a"]), "look @a ");
  assert.equal(F.appendMentions("look\n", ["@a"]), "look\n@a ");
  assert.equal(F.appendMentions("look", ["@a", '@"b c"']), 'look @a @"b c" ');
  assert.equal(F.appendMentions("look", []), "look", "nothing dropped changes nothing");
  assert.ok(!F.appendMentions("a  ", ["@x"]).includes("   "), "no space is added to a draft that ends in one");
});

const row = (path, kind = "file") => ({ path, name: F.baseName(path), kind, thumb: null });

check("mentionsIn: boundary, first-occurrence order, once each", () => {
  const dropped = { "@/b": row("/b"), "@/a": row("/a"), '@"/c d"': row("/c d") };
  const tokens = text => F.mentionsIn(text, dropped).map(r => r.token);
  assert.deepEqual(tokens("x @/a y @/b"), ["@/a", "@/b"], "text order, not map order");
  assert.deepEqual(tokens("@/b @/a @/b"), ["@/b", "@/a"], "each once");
  assert.deepEqual(tokens('see @"/c d" and (@/a) and "@/b"'), ['@"/c d"', "@/a", "@/b"], "after whitespace, ( or a quote");
  assert.deepEqual(tokens("mail@/a"), [], "an @ glued to a word is not a mention");
  assert.deepEqual(tokens("@/a/more @/b.txt"), [], "a longer path is another mention");
  assert.deepEqual(tokens("@/a. @/b,"), ["@/a", "@/b"], "trailing punctuation ends the mention");
  assert.deepEqual(tokens("@/a@/b"), ["@/a"], "omp's match stops at the next @; the second is glued");
  assert.deepEqual(tokens(""), []);
  assert.deepEqual(F.mentionsIn("@/a", dropped)[0], { token: "@/a", path: "/a", name: "a", kind: "file", thumb: null });
  assert.deepEqual(F.mentionsIn("@/a", {}), []);
});

check("removeMention: every occurrence goes with one adjacent space, never a double space", () => {
  assert.equal(F.removeMention("a @/x b", "@/x"), "a b");
  assert.equal(F.removeMention("a @/x", "@/x"), "a");
  assert.equal(F.removeMention("@/x b", "@/x"), "b");
  assert.equal(F.removeMention("@/x", "@/x"), "");
  assert.equal(F.removeMention("a @/x @/x b", "@/x"), "a b");
  assert.equal(F.removeMention("@/x @/x", "@/x"), "");
  assert.equal(F.removeMention("a @/x\nb", "@/x"), "a\nb");
  assert.equal(F.removeMention("a @/x @/y b", "@/x"), "a @/y b");
  assert.equal(F.removeMention('a @"/c d" b', '@"/c d"'), "a b");
  assert.equal(F.removeMention("a @/xy @/x", "@/x"), "a @/xy", "only the mention itself");
  assert.equal(F.removeMention("no mention", "@/x"), "no mention");
});

check("baseName: both separators, trailing separators ignored", () => {
  assert.equal(F.baseName("/home/me/a.txt"), "a.txt");
  assert.equal(F.baseName("C:\\Users\\me\\a b.pdf"), "a b.pdf");
  assert.equal(F.baseName("/home/me/dir/"), "dir");
  assert.equal(F.baseName("C:\\Users\\me\\dir\\"), "dir");
  assert.equal(F.baseName("/"), "/");
});

const idle = { text: "", dropped: {}, attachNote: null, historyNav: 3 };

check("planDrop and dropInto: tokens in the text, a pending entry each, what cannot be mentioned in the note", () => {
  const plan = F.planDrop(["/a/x.png", "/a/x.png", "/b c/y.txt", `/q "1" '2'`], 2);
  assert.deepEqual(plan.items.map(i => i.token), ["@/a/x.png", '@"/b c/y.txt"'], "a path dropped twice is mentioned once");
  assert.deepEqual(plan.unmentioned, ["", "", `q "1" '2'`], "unreadable paths have no name");
  const next = F.dropInto({ ...idle, text: "see" }, plan);
  assert.equal(next.text, 'see @/a/x.png @"/b c/y.txt" ');
  assert.equal(next.historyNav, null, "an edit ends a history recall");
  assert.deepEqual(next.dropped["@/a/x.png"], { path: "/a/x.png", name: "x.png", kind: "pending", thumb: null });
  assert.deepEqual(next.attachNote, { overCap: [], unreadable: [], unmentioned: plan.unmentioned });
  const more = F.dropInto(next, F.planDrop([], 1));
  assert.deepEqual(more.attachNote.unmentioned, [...plan.unmentioned, ""], "a later drop adds to the note");
  assert.equal(more.text, next.text, "nothing to mention, nothing appended");
  assert.equal(F.dropInto(idle, F.planDrop(["/a"], 0)).attachNote, null, "a clean drop leaves the note alone");
});

check("dropInto: a path the text already mentions is not appended again and keeps its chip", () => {
  const shown = F.withPreview(F.dropInto(idle, F.planDrop(["/a/x.png"], 0)), "@/a/x.png", { kind: "image", thumb: "data:t" });
  const again = F.dropInto(shown, F.planDrop(["/a/x.png", "/b"], 0));
  assert.equal(again.text, "@/a/x.png @/b ", "only the new path is appended");
  assert.deepEqual(again.dropped["@/a/x.png"], { path: "/a/x.png", name: "x.png", kind: "image", thumb: "data:t" }, "its chip is not reset");
  assert.equal(again.dropped["@/b"].kind, "pending");
  const typed = F.dropInto({ ...idle, text: "see @/c" }, F.planDrop(["/c"], 0));
  assert.equal(typed.text, "see @/c", "a hand-typed mention of the path is not doubled");
  assert.equal(typed.dropped["@/c"].kind, "pending", "but it gets a chip");
  const longer = F.dropInto({ ...idle, text: "see @/c/d" }, F.planDrop(["/c"], 0));
  assert.equal(longer.text, "see @/c/d @/c ", "a longer path is another mention");
});

check("withPreview fills the entry once; a removed entry stays removed", () => {
  const dropped = F.dropInto(idle, F.planDrop(["/a/x.png"], 0));
  const done = F.withPreview(dropped, "@/a/x.png", { kind: "image", thumb: "data:image/png;base64,AA==" });
  assert.deepEqual(done.dropped["@/a/x.png"], { path: "/a/x.png", name: "x.png", kind: "image", thumb: "data:image/png;base64,AA==" });
  assert.equal(F.withPreview(dropped, "@/gone", { kind: "image", thumb: "x" }), dropped);
  assert.equal(F.withPreview(dropped, "@/a/x.png", { kind: "tooLarge", thumb: null }).dropped["@/a/x.png"].kind, "tooLarge");
});

check("pruneDropped: keeps tokens in text, undo, or redo; handles missing/null edits; preserves reference when unchanged", () => {
  const dropped = { "@/a": row("/a"), "@/b": row("/b"), "@/c": row("/c"), "@/d": row("/d") };
  const draft = {
    ...idle,
    text: "now @/a",
    dropped,
    edits: { undo: [{ text: "was @/b" }], redo: [{ text: "later @/c" }] },
  };
  const pruned = F.pruneDropped(draft);
  assert.deepEqual(Object.keys(pruned.dropped), ["@/a", "@/b", "@/c"], "keeps tokens in text, undo, and redo; drops unreachable @/d");
  assert.equal(F.pruneDropped(pruned), pruned, "identical draft reference when nothing is pruned");

  const noEdits = { ...idle, text: "see @/a", dropped: { "@/a": row("/a"), "@/d": row("/d") } };
  assert.deepEqual(Object.keys(F.pruneDropped(noEdits).dropped), ["@/a"], "handles undefined edits");
  const nullEdits = { ...noEdits, edits: null };
  assert.deepEqual(Object.keys(F.pruneDropped(nullEdits).dropped), ["@/a"], "handles null edits");
  const unchangedNullEdits = { ...idle, text: "see @/a", dropped: { "@/a": row("/a") }, edits: null };
  assert.equal(F.pruneDropped(unchangedNullEdits), unchangedNullEdits, "unchanged reference with null edits");
});

check("routeDrop: images go out to attach in drop order, every other kind is mentioned with its preview", () => {
  const items = F.planDrop(["/a/x.png", "/n.txt", "/b/y.jpg", "/big.png", "/dir", "/gone"], 0).items;
  const img = data => ({ type: "image", mimeType: "image/png", data });
  const previews = [
    { kind: "image", thumb: null, image: img("X") },
    { kind: "file", thumb: null },
    { kind: "image", thumb: null, image: img("Y") },
    { kind: "tooLarge", thumb: null },
    { kind: "folder", thumb: null },
    { kind: "missing", thumb: null },
  ];
  const { images, mention } = F.routeDrop(items, previews);
  assert.deepEqual(images, [{ name: "x.png", image: img("X") }, { name: "y.jpg", image: img("Y") }]);
  const next = mention({ ...idle, text: "see" });
  assert.equal(next.text, "see @/n.txt @/big.png @/dir @/gone ", "the images are not mentioned");
  assert.deepEqual(F.mentionsIn(next.text, next.dropped).map(r => r.kind), ["file", "tooLarge", "folder", "missing"]);
  assert.equal(next.historyNav, null);
  const odd = F.planDrop(["/n.txt", `/q "1" '2'`, `/q "1" '2'`, "S:\\p.png"], 1, true);
  assert.deepEqual(odd.items.map(i => [i.name, i.token]), [["n.txt", "@/n.txt"], [`q "1" '2'`, null], ["p.png", null]], "attach mode keeps the paths no token can carry, once each");
  assert.deepEqual(odd.unmentioned, [""]);
  const routed = F.routeDrop(odd.items, [{ kind: "file", thumb: null }, { kind: "folder", thumb: null }, { kind: "image", thumb: null, image: img("P") }]);
  assert.deepEqual(routed.images, [{ name: "p.png", image: img("P") }], "an image needs no token");
  const noted = routed.mention(idle);
  assert.equal(noted.text, "@/n.txt ");
  assert.deepEqual(noted.attachNote.unmentioned, [`q "1" '2'`], "anything else without a token is reported");
});

{
  const label = "limitConcurrency: at most `limit` tasks run, the rest start in call order as one settles";
  try {
    const run = F.limitConcurrency(2);
    const started = [];
    const finish = new Map();
    const task = id => () => new Promise((resolve, reject) => { started.push(id); finish.set(id, { resolve, reject }); });
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const results = ["a", "b", "c", "d"].map(id => run(task(id)));
    await flush();
    assert.deepEqual(started, ["a", "b"], "two at once");
    finish.get("b").resolve("B");
    await flush();
    assert.deepEqual(started, ["a", "b", "c"], "the next one starts when one settles");
    finish.get("a").reject(new Error("boom"));
    await flush();
    assert.deepEqual(started, ["a", "b", "c", "d"], "a rejected task frees its slot too");
    finish.get("c").resolve("C");
    finish.get("d").resolve("D");
    const settled = await Promise.allSettled(results);
    assert.deepEqual(settled.map(s => s.value ?? s.reason.message), ["boom", "B", "C", "D"], "each call settles as its task did");
    const sync = await F.limitConcurrency(1)(() => { throw new Error("sync"); }).catch(e => e.message);
    assert.equal(sync, "sync", "a task that throws rejects its call");
  } catch (err) {
    console.error(`FAILED: ${label}`);
    throw err;
  }
  passed++;
}

console.log(`file-drop: ${passed} checks passed`);
