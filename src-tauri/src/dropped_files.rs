//! Files dragged onto the window (`docs/architecture/file-drop.md`).
//!
//! `dragDropEnabled: true` makes Tauri take every file drop, so the OS paths
//! arrive here, never in the page. Tauri delivers the main window's drags as
//! `RunEvent::WindowEvent` with `WindowEvent::DragDrop` (never as a
//! `WebviewEvent`), which `handle_run_event` hands to [`on_drag`]. Relative
//! paths are ignored, on `Enter` as on `Drop`: wry on Linux makes one out of a
//! non-`file://` URI such as a dragged browser link, so a drag of only those
//! never shows the hover. A drop is canonicalised, recorded in
//! [`DroppedFiles`] and announced to the main webview as `drop://files`; the
//! page turns the paths into `@path` mentions and asks
//! [`DroppedFiles::preview`] for a thumbnail or the kind of each one. That
//! command reads only a path the OS drop delivered, so the webview cannot
//! make Rust read an arbitrary file.

use std::collections::VecDeque;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, DragDropEvent, Emitter, EventTarget, Manager};

use crate::external_open::strip_verbatim;
use crate::project_file::{image_mime, MAX_IMAGE_BYTES};

/// The drag is over the window (`{ over: bool }`).
const HOVER_EVENT: &str = "drop://hover";
/// A drop landed (`{ paths: [canonical…], skipped: n }`).
const FILES_EVENT: &str = "drop://files";
const MAIN_LABEL: &str = "main";
/// Paths the preview command still answers for; the oldest is evicted.
const MAX_REGISTERED: usize = 256;

/// What a dropped path is, as the chip shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DroppedKind {
    Image,
    File,
    Folder,
    /// An image over [`MAX_IMAGE_BYTES`]: mentioned, but no thumbnail.
    TooLarge,
    Missing,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedPreview {
    kind: DroppedKind,
    size: u64,
    mime_type: Option<&'static str>,
    /// Base64 of an [`DroppedKind::Image`].
    data: Option<String>,
}

impl DroppedPreview {
    const fn bare(kind: DroppedKind, size: u64) -> Self {
        Self {
            kind,
            size,
            mime_type: None,
            data: None,
        }
    }
}

/// The canonical paths of the most recent drops.
#[derive(Default)]
pub struct DroppedFiles {
    paths: Mutex<VecDeque<String>>,
}

impl DroppedFiles {
    /// Remember `paths` as the newest entries; a repeat moves to the back.
    fn record(&self, paths: Vec<String>) {
        let mut known = self.paths.lock().unwrap_or_else(PoisonError::into_inner);
        for path in paths {
            known.retain(|p| *p != path);
            known.push_back(path);
        }
        let excess = known.len().saturating_sub(MAX_REGISTERED);
        known.drain(..excess);
    }

    fn contains(&self, path: &str) -> bool {
        let known = self.paths.lock().unwrap_or_else(PoisonError::into_inner);
        known.iter().any(|p| p == path)
    }

    /// What `path` is now. `Err` for a path no drop delivered.
    pub fn preview(&self, path: &str) -> Result<DroppedPreview, String> {
        if !self.contains(path) {
            return Err(format!("not a dropped file: {path}"));
        }
        read_preview(path)
    }
}

fn read_preview(path: &str) -> Result<DroppedPreview, String> {
    let failed = |e: std::io::Error| format!("failed to read {path}: {e}");
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(DroppedPreview::bare(DroppedKind::Missing, 0));
        }
        Err(e) => return Err(failed(e)),
    };
    if meta.is_dir() {
        return Ok(DroppedPreview::bare(DroppedKind::Folder, 0));
    }
    let size = meta.len();
    // Only a regular file is ever opened: a FIFO named `x.png` would block.
    let Some(mime) = image_mime(path).filter(|_| meta.is_file()) else {
        return Ok(DroppedPreview::bare(DroppedKind::File, size));
    };
    if size > MAX_IMAGE_BYTES {
        return Ok(DroppedPreview::bare(DroppedKind::TooLarge, size));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(size).unwrap_or(0));
    // `cap + 1`: a file that grew since `metadata` still can't overrun it.
    let read =
        std::fs::File::open(path).and_then(|f| f.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes));
    match read {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(DroppedPreview::bare(DroppedKind::Missing, 0));
        }
        Err(e) => return Err(failed(e)),
    }
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Ok(DroppedPreview::bare(DroppedKind::TooLarge, size));
    }
    Ok(DroppedPreview {
        mime_type: Some(mime),
        data: Some(STANDARD.encode(&bytes)),
        ..DroppedPreview::bare(DroppedKind::Image, size)
    })
}

/// The absolute dropped paths as canonical UTF-8 strings (symlinks and `..`
/// resolved, the Windows verbatim prefix stripped), and how many of them were
/// left out because they no longer resolve or are not UTF-8. Relative paths
/// are neither: they name no dropped file.
fn canonicalize_all(paths: &[PathBuf]) -> (Vec<String>, usize) {
    let mut canonical = Vec::with_capacity(paths.len());
    let mut skipped = 0;
    for path in paths.iter().filter(|p| p.is_absolute()) {
        let resolved = path.canonicalize().ok();
        match resolved.and_then(|r| r.into_os_string().into_string().ok()) {
            Some(text) => canonical.push(strip_verbatim(text)),
            None => skipped += 1,
        }
    }
    (canonical, skipped)
}

/// One drag event: the hover state, and on a drop the record, then the paths.
fn handle(files: &DroppedFiles, event: &DragDropEvent, emit: impl Fn(&str, Value)) {
    match event {
        // A drag of only relative paths (a link) carries no file to drop.
        DragDropEvent::Enter { paths, .. } if paths.iter().any(|p| p.is_absolute()) => {
            emit(HOVER_EVENT, json!({ "over": true }));
        }
        DragDropEvent::Leave => emit(HOVER_EVENT, json!({ "over": false })),
        DragDropEvent::Drop { paths, .. } => {
            emit(HOVER_EVENT, json!({ "over": false }));
            let (canonical, skipped) = canonicalize_all(paths);
            // Only relative paths (a dragged link): no file was dropped.
            if canonical.is_empty() && skipped == 0 {
                return;
            }
            let payload = json!({ "paths": canonical, "skipped": skipped });
            files.record(canonical);
            emit(FILES_EVENT, payload);
        }
        // `Over` repeats while the pointer moves; `Enter` already said it.
        _ => {}
    }
}

/// A file drag over the main window (`WindowEvent::DragDrop`, routed by
/// `handle_run_event`), announced to the main webview window.
pub fn on_drag(app: &AppHandle, drag: &DragDropEvent) {
    let files = app.state::<Arc<DroppedFiles>>();
    handle(&files, drag, |name, payload| {
        if let Err(e) = app.emit_to(EventTarget::webview_window(MAIN_LABEL), name, payload) {
            eprintln!("[omp-desktop] {name} not delivered: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use std::path::Path;

    use tauri::PhysicalPosition;

    use super::*;
    use crate::test_support::TempDir;

    fn at() -> PhysicalPosition<f64> {
        PhysicalPosition::new(0.0, 0.0)
    }

    fn text(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }

    fn registered(paths: &[&Path]) -> DroppedFiles {
        let files = DroppedFiles::default();
        files.record(paths.iter().map(|p| text(p)).collect());
        files
    }

    #[test]
    fn registry_is_bounded_and_keeps_the_newest() {
        let files = DroppedFiles::default();
        files.record(vec!["first".to_owned(), "repeat".to_owned()]);
        files.record((0..MAX_REGISTERED - 2).map(|n| format!("p{n}")).collect());
        // `repeat` is renewed, so the next entry evicts `first` instead.
        files.record(vec!["repeat".to_owned(), "newest".to_owned()]);
        assert!(!files.contains("first"));
        assert!(files.contains("repeat"));
        assert!(files.contains("newest"));
        assert!(files.contains("p0"));
        assert_eq!(files.paths.lock().unwrap().len(), MAX_REGISTERED);
    }

    #[test]
    fn preview_refuses_a_path_no_drop_delivered() {
        let dir = TempDir::new("drop", "unregistered");
        let secret = dir.path().join("secret.png");
        std::fs::write(&secret, b"x").unwrap();
        let files = registered(&[&dir.path().join("other.png")]);
        assert!(files.preview(&text(&secret)).is_err());
    }

    #[test]
    fn a_dropped_folder_does_not_open_its_contents() {
        let dir = TempDir::new("drop", "folder");
        let secret = dir.path().join("secret.png");
        std::fs::write(&secret, b"x").unwrap();
        let files = registered(&[dir.path()]);
        assert_eq!(
            files.preview(&text(dir.path())).unwrap().kind,
            DroppedKind::Folder
        );
        assert!(files.preview(&text(&secret)).is_err());
    }

    #[test]
    fn image_under_the_cap_carries_base64_and_mime() {
        let dir = TempDir::new("drop", "image");
        let png = dir.path().join("pic.PNG");
        std::fs::write(&png, [1u8, 2, 3, 250]).unwrap();
        let preview = registered(&[&png]).preview(&text(&png)).unwrap();
        assert_eq!(preview.kind, DroppedKind::Image);
        assert_eq!(preview.size, 4);
        assert_eq!(preview.mime_type, Some("image/png"));
        assert_eq!(preview.data.as_deref(), Some("AQID+g=="));
        let json = serde_json::to_value(&preview).unwrap();
        assert_eq!(json["kind"], "image");
        assert_eq!(json["mimeType"], "image/png");
    }

    #[test]
    fn image_over_the_cap_is_too_large_without_data() {
        let dir = TempDir::new("drop", "huge");
        let jpg = dir.path().join("huge.jpg");
        let file = std::fs::File::create(&jpg).unwrap();
        file.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        let preview = registered(&[&jpg]).preview(&text(&jpg)).unwrap();
        assert_eq!(preview.kind, DroppedKind::TooLarge);
        assert_eq!(preview.size, MAX_IMAGE_BYTES + 1);
        assert!(preview.data.is_none() && preview.mime_type.is_none());
        let json = serde_json::to_value(&preview).unwrap();
        assert_eq!(json["kind"], "tooLarge");
    }

    #[test]
    fn text_folder_and_vanished_paths() {
        let dir = TempDir::new("drop", "kinds");
        let notes = dir.path().join("notes.txt");
        let gone = dir.path().join("gone.png");
        std::fs::write(&notes, "hello").unwrap();
        std::fs::write(&gone, "x").unwrap();
        let files = registered(&[&notes, dir.path(), &gone]);
        std::fs::remove_file(&gone).unwrap();
        let kind = |p: &Path| files.preview(&text(p)).unwrap();
        let notes = kind(&notes);
        assert_eq!((notes.kind, notes.size), (DroppedKind::File, 5));
        assert!(notes.data.is_none());
        assert_eq!(kind(dir.path()).kind, DroppedKind::Folder);
        assert_eq!(kind(&gone).kind, DroppedKind::Missing);
    }

    #[test]
    fn canonical_paths_resolve_dots_and_symlinks_and_count_the_rest() {
        let dir = TempDir::new("drop", "canon");
        let real = dir.path().join("real.txt");
        std::fs::write(&real, "x").unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let dotted = dir.path().join("sub").join("..").join("real.txt");
        let missing = dir.path().join("nope.txt");
        #[allow(unused_mut)]
        let mut dropped = vec![dotted, missing];
        #[cfg(unix)]
        {
            let link = dir.path().join("link.txt");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            dropped.push(link);
        }
        let expected = strip_verbatim(text(&real.canonicalize().unwrap()));
        let (paths, skipped) = canonicalize_all(&dropped);
        assert_eq!(skipped, 1);
        assert_eq!(paths.len(), dropped.len() - 1);
        assert!(paths.iter().all(|p| *p == expected), "{paths:?}");
    }

    #[test]
    fn drag_events_emit_hover_and_record_a_drop_before_announcing_it() {
        let dir = TempDir::new("drop", "events");
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        let files = DroppedFiles::default();
        let seen = RefCell::new(Vec::new());
        let run = |event: DragDropEvent| {
            handle(&files, &event, |name, payload| {
                let registered = payload["paths"]
                    .as_array()
                    .map(|paths| paths.iter().all(|p| files.contains(p.as_str().unwrap())));
                seen.borrow_mut()
                    .push((name.to_owned(), payload, registered));
            });
        };
        let expected = text(&file.canonicalize().unwrap());
        run(DragDropEvent::Enter {
            // A real drag carries its paths on `Enter` too; the drop below
            // takes `file` itself.
            paths: vec![file.clone()],
            position: at(),
        });
        run(DragDropEvent::Over { position: at() });
        run(DragDropEvent::Leave);
        run(DragDropEvent::Drop {
            // `Cargo.toml` resolves against the test's working directory,
            // so only the relative-path rule keeps it out.
            paths: vec![
                file,
                dir.path().join("gone"),
                PathBuf::from("Cargo.toml"),
                PathBuf::from("example.com/page"),
            ],
            position: at(),
        });
        let seen = seen.into_inner();
        let hover = |over: bool| (HOVER_EVENT.to_owned(), json!({ "over": over }), None);
        assert_eq!(seen[..3], [hover(true), hover(false), hover(false)]);
        assert_eq!(
            seen[3],
            (
                FILES_EVENT.to_owned(),
                json!({ "paths": [strip_verbatim(expected)], "skipped": 1 }),
                Some(true)
            )
        );
        assert_eq!(seen.len(), 4);
    }

    #[test]
    fn a_drop_of_only_relative_paths_announces_nothing() {
        let files = DroppedFiles::default();
        let seen = RefCell::new(Vec::new());
        let relative = || {
            vec![
                PathBuf::from("Cargo.toml"),
                PathBuf::from("example.com/page"),
            ]
        };
        let run = |event: DragDropEvent| {
            handle(&files, &event, |name, payload| {
                seen.borrow_mut().push((name.to_owned(), payload));
            });
        };
        run(DragDropEvent::Enter {
            paths: relative(),
            position: at(),
        });
        run(DragDropEvent::Drop {
            paths: relative(),
            position: at(),
        });
        let hover_off = (HOVER_EVENT.to_owned(), json!({ "over": false }));
        assert_eq!(seen.into_inner(), [hover_off]);
        assert!(files.paths.lock().unwrap().is_empty());
    }
}
