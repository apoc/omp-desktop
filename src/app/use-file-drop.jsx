// Files dragged onto the window (docs/architecture/file-drop.md): Rust
// receives every file drop natively and emits `drop://hover` (the drag
// entered or left the window) and `drop://files` (the paths); the composer
// of the tab on screen turns them into @-mentions (app/file-drop.js) or, with
// Settings → Composer → Dropped files on "attach image", attaches the images.

const _FD_THUMB_EDGE = 96;
// Previews in flight at once: each may carry an 8 MiB image as base64.
const _FD_previewSlot = window.OMP_FILE_DROP.limitConcurrency(3);

/** The composer's hover highlight, and `onDrop({ paths, skipped })` for a
 *  drop — both only while `enabled` and the element `rootRef` points at is
 *  on screen (not under the Settings tab, not display:none in a full-view
 *  panel). Returns whether a drag is hovering. `onDrop` may change every render. */
function useFileDrop(rootRef, enabled, onDrop) {
  const [over, setOver] = React.useState(false);
  const live = React.useRef({ enabled, onDrop });
  live.current = { enabled, onDrop };
  React.useEffect(() => {
    const listen = window.__TAURI__?.event?.listen;
    if (!listen) return undefined;
    const shown = () => live.current.enabled && (rootRef.current?.getClientRects().length ?? 0) > 0;
    let stopped = false;
    const unlisten = [];
    const on = (name, handler) => listen(name, e => { if (!stopped) handler(e.payload); })
      .then(off => { if (stopped) off(); else unlisten.push(off); })
      .catch(() => {});
    on("drop://hover", p => setOver(p.over && shown()));
    on("drop://files", p => {
      setOver(false);
      if (shown()) live.current.onDrop(p);
    });
    return () => { stopped = true; unlisten.forEach(off => off()); };
  }, []);
  return over && enabled;
}

// A small thumbnail data URL of an image data URL: the full image (up to
// 8 MiB from Rust) is dropped as soon as it is decoded. Rejects when the
// image cannot be decoded or drawn.
async function _FD_thumb(url) {
  const img = await window.OMP_IMAGES.decode(url);
  if (!img.naturalWidth || !img.naturalHeight) return null; // an SVG without an intrinsic size
  const { width, height } = window.OMP_IMAGES.fitWithin(img.naturalWidth, img.naturalHeight, _FD_THUMB_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(img, 0, 0, width, height);
  return canvas.toDataURL("image/png");
}

/** What the chip of a dropped path shows: `{ kind, thumb }` from Rust's
 *  `dropped_file_preview` (a failed call is a missing file; an image that
 *  cannot be decoded or drawn keeps its kind, with no thumbnail). With
 *  `attach` (Dropped files: attach image) an image comes back as
 *  `{ kind: "image", thumb: null, image }`, `image` the ImageContent of the
 *  file, for the composer to attach. At most three run at once. */
function loadDropPreview(path, attach = false) {
  return _FD_previewSlot(async () => {
    let preview;
    try {
      preview = await window.__TAURI__.core.invoke("dropped_file_preview", { path });
    } catch {
      return { kind: "missing", thumb: null };
    }
    if (preview.kind !== "image") return { kind: preview.kind, thumb: null };
    if (attach) return { kind: "image", thumb: null, image: { type: "image", mimeType: preview.mimeType, data: preview.data } };
    const thumb = await _FD_thumb(`data:${preview.mimeType};base64,${preview.data}`).catch(() => null);
    return { kind: "image", thumb };
  });
}

Object.assign(window, { useFileDrop, loadDropPreview });
