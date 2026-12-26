# File drop → @-mention or attached image

Files (or folders) dragged from the OS file manager onto the window become `@path` mentions in the composer draft of the tab on screen. omp reads a mentioned file itself when a *prompt* is sent (`utils/file-mentions.ts` in oh-my-pi: text, images up to 25 MB that omp resizes, PDF/Office via markit, audio, video, directories), so the desktop sends no file data. Clipboard paste and the attach-image button are unchanged: images attached as data (`images` of the RPC command), counted by Settings → Composer → Images per message. A dropped file does not count toward that limit — unless Settings → Composer → Dropped files is "attach image" ([Attach mode](#attach-mode)).

Code: `src-tauri/src/dropped_files.rs` (events, registry, preview command), `app/file-drop.js` (pure), `app/use-file-drop.jsx` (listeners, preview), `design/drop-chips.jsx`, `design/composer.jsx`.

## Rust

- `tauri.conf.json`: the main window has `"dragDropEnabled": true`. Tauri consumes every file drop natively on every platform; the page never gets the drop (on Linux it still sees a file drag's `dragenter`/`dragover`, on macOS and Windows no HTML5 drag events at all). `lib.rs` `handle_run_event` routes `RunEvent::WindowEvent { label: "main", event: WindowEvent::DragDrop(..) }` to `dropped_files::on_drag`. Without Tauri's `unstable` feature the drop arrives as a window event, never as `WebviewEvent::DragDrop`, so an `on_webview_event` handler would never see it.
- Events, to the main webview window only: `drop://hover` `{ over: bool }` and `drop://files` `{ paths: [string], skipped: n }`. `{ over: true }` is emitted only when the drag's `Enter` carries at least one absolute path; `Leave` and `Drop` always emit `{ over: false }`. A drag of only relative paths (on Linux, a browser link, see below) shows no hover, and a drop that leaves no path and nothing skipped emits only `drop://hover` `{ over: false }`.
- `paths` are canonical (`std::fs::canonicalize`, Windows verbatim prefix stripped by the helper `external_open.rs` uses) and UTF-8; `skipped` counts the dropped absolute paths that failed to canonicalise or are not UTF-8. A relative path is ignored: not canonicalised, not recorded, not counted. On Linux wry turns a dragged URI that is not `file://` (a link dragged from a browser) into one.
- Registry: the canonical paths of recent drops (the latest 256), recorded before `drop://files` is emitted. It is the only way the webview can make Rust read a file: `dropped_file_preview(path)` refuses any path not in it.
- `dropped_file_preview(path)` → `{ kind, size, mimeType, data }`. `kind` is `image` (image type by extension, at most `project_file::MAX_IMAGE_BYTES` = 8 MiB; `data` is the base64 file), `file`, `folder`, `tooLarge` (an image over the cap; no data) or `missing`.

## Frontend

- `useFileDrop(rootRef, enabled, onDrop)` listens to both events. They act only while the composer is shown: `enabled` is false while the Settings tab, the plan board, a modal overlay or the tab's file preview covers it (the composer stays mounted), and the composer element must have layout boxes (a full-view browser or files panel hides it with `display: none`). A hover over a hidden composer shows nothing and a drop there is ignored. `drop://files` always ends the hover. It returns whether a drag hovers, which sets `.composer.drop-on`. Unmounting removes both listeners, also when it comes before `listen` resolved.
- A drop goes to the tab on screen when it lands (`sessionIdRef`), through `updateOpenDraft`: `OMP_FILE_DROP.dropInto` appends the tokens the text does not mention yet (`appendMentions`), adds a `draft.dropped` entry per path that has none (`{ path, name, kind: "pending", thumb: null }`, keyed by token; dropping a path again keeps its chip), and clears `historyNav`. Then `loadDropPreview(path)` calls `dropped_file_preview`, at most three at once (`limitConcurrency`: each may carry an 8 MiB image as base64), and `withPreview` fills `kind` and `thumb`: an `image` is decoded (`OMP_IMAGES.decode`) and drawn into a 96 px PNG data URL (`OMP_IMAGES.fitWithin`), and only that small URL is kept. A failed call is `missing`; an image that cannot be decoded or drawn keeps `kind: "image"` with no thumbnail. A result for a draft that was sent meanwhile or a tab closed meanwhile is dropped if its entry no longer exists.
- In mention mode dropped files do not touch `attachments`, `pendingImages` or the image limit. `draft.dropped` resets with the rest of the draft on send.

## Attach mode

Tweak `dropAction` (`"mention"`, the default, or `"attach"`; Settings → Composer → Images → Dropped files), read at drop time through a ref, so a change applies to the next drop. With `"attach"`:

- `planDrop(paths, skipped, true)` keeps every dropped path as an item once, also one no token can carry (`token: null`: both quote kinds, Windows drive S); `skipped` goes into the attach note at once (`dropInto` with no items). The drop starts the note like a paste batch does: an older note is dropped when no image preparation or other drop is in flight, else kept.
- Each item's preview is fetched with `loadDropPreview(path, true)` (same three-at-once limit), which skips the thumbnail and returns an image as `{ kind: "image", thumb: null, image }`, `image` the ImageContent of Rust's data.
- From the drop until all its previews are back, the drop counts in the draft's `resolvingDrops`, which blocks send and steer like `pendingImages` does and survives a send's reset. It holds no image slot: a paste meanwhile is admitted against the limit as if the drop were not there.
- `routeDrop(items, previews)` then splits them in drop order: `image` → `{ name, image }` to attach, with or without a token; `file`, `folder`, `tooLarge` (an image over 8 MiB) and `missing` → `mention(draft)`, which mentions them as `dropInto` does, each chip already carrying its preview, and puts the names of those without a token in the note ("could not be mentioned").
- The images go through the composer's `attachImages`, the path picked and pasted files take: room = image limit − attachments − `pendingImages`, `OMP_IMAGES.normalizeImage` (the edge cap and re-encode of a paste), `appendCapped` against the latest draft, in drop order. Their batch starts before the drop stops counting, so it adds to the drop's note. Over the limit (`overCap`) and undecodable (`unreadable`) images are named in the attach note by base name. Only the normalized ImageContent stays in the draft.
- Everything lands in the tab the drop landed in (`updateOpenDraft`); a tab closed meanwhile gets nothing back. The caret moves to the end of the text only when that tab is still on screen.
- The mentions appear only once every preview of the drop is back (an item's kind decides whether it is mentioned at all), and the previews of one drop are held together until then, image data included.

## Token rules (`app/file-drop.js`)

A token must read back through omp's `extractFileMentions` as exactly the dropped path (`tests/test-file-drop.mjs` runs a copy of omp's regexes and boundary/strip rules):

1. bare `@path` when the path has no whitespace, `@`, `"`, `'`, no leading character of ``[`"'([{<]`` and no trailing character of ``[)\]}>.,;:!?"'`]``;
2. else `@"path"` when it has no `"` and no leading or trailing whitespace (omp trims a quoted body);
3. else `@'path'` when it has no `'` and no leading or trailing whitespace;
4. else no token: the path is not mentioned and the composer's attach note says so ("N dropped files could not be mentioned", the names listed; `attachNote.unmentioned`).

A path whose first colon follows `s` (a Windows path on drive S) has no token either: omp skips `@s:` mentions (its secrets namespace).

`skipped > 0` from Rust is reported in the same note, with no names.

## Chips follow the text

`mentionsIn(text, draft.dropped)` lists the entries whose token the text still holds as a mention: at the start or after whitespace or one of ``([{<"'` ``, and — for a bare token — ending where omp's match ends (whitespace, `@`, the end, after trailing punctuation), so `@/a/b` is not found inside `@/a/b/c`. They are in order of first occurrence, once each. `DropChips` renders them like `.attach-chip`: a thumbnail for an image, a file / folder / warning icon and the name otherwise; the path is the tooltip. The × removes every occurrence of the mention with one adjacent space (never leaving a double space). Like deleting the mention by hand, it hides the chip. Its preview stays available only while the mention can still be recovered with undo or redo.

## Steer and follow-up

omp expands mentions only for a *prompt*. A steer or follow-up sent mid-turn is not expanded: the model gets the path text and may `read` it. This is accepted; there is no special casing.

## Stray drops

`app-live.jsx` handles the drag events no other handler took, through `OMP_IMAGES.dragVerdict(type, dataTransfer)`; where on the page the drag is does not matter:

- `dragenter` / `dragover` carrying `Files` or `text/uri-list` → accepted everywhere, editable fields included (`preventDefault()`, `dropEffect = "copy"`). This is required on Linux: a file drag from a GTK source carries `text/uri-list` (sometimes `Files` as well), wry's drag-motion handler leaves the verdict to WebKit, and WebKitGTK reports a refused dragover to GTK as "no action", so GTK cancels the drop and Tauri never gets it — only `drag-leave` arrives. WebKit's own edit handling over the textarea does not accept such a drag either (measured: a file dropped on the textarea was cancelled until the page accepted it there too). Accepting cannot navigate the webview: Tauri/wry consume the drop itself.
- `drop` with `text/uri-list` that still reaches the page → refused everywhere, editable fields included (`preventDefault()`): the accepted dragover skips WebKit's edit path, so such a drop would otherwise load the URL, and `navigation_guard.rs` would open it in the system browser. Only Linux shows HTML5 drag events to the page at all (macOS and Windows deliver none: wry answers every drag natively there), and on Linux wry consumes every uri-list drop it has paths for, so this is a guard for one it did not consume.
- Consequence: a link dragged onto the composer textarea is not inserted as text. On Linux Tauri consumes link drags anyway (Platform notes), so nothing is lost there.
- Anything else (a text selection, a drop of `Files` only) keeps the browser's handling.

## Platform notes

Windows and macOS: with Tauri's drop on, the page receives no HTML5 drag events at all (wry handles every drag natively); the composer's image paste is unaffected. Linux: the page sees a file drag's `dragenter`/`dragover` but never its drop, and it must accept the dragover everywhere, the textarea included (see Stray drops), or GTK cancels the drop. Known limit on Linux: Tauri also consumes a link dragged from a browser onto the window, the textarea included (wry delivers it as a relative path, which `on_drag` ignores), so no text is inserted and nothing is mentioned. Not exercised on Windows or macOS (Linux only).
