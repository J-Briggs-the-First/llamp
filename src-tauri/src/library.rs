//! Finding audio files on disk and reading their tags.

use std::path::Path;

use base64::Engine as _;
use lofty::prelude::*;
use serde::Serialize;
use walkdir::WalkDir;

pub const AUDIO_EXTS: &[&str] = &["mp3", "flac", "ogg", "oga", "opus", "wav", "m4a", "aac", "mp4", "aiff", "aif", "caf", "mka", "webm"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMeta {
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub track_no: Option<u32>,
    pub duration: Option<f64>,
    pub bitrate: Option<u32>,
    pub sample_rate: Option<u32>,
    pub format: Option<String>,
}

pub fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Expands files and folders (recursively) into a sorted list of audio files.
pub fn scan(paths: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for p in paths {
        let path = Path::new(p);
        if path.is_dir() {
            let mut found: Vec<String> = WalkDir::new(path)
                .follow_links(true)
                .into_iter()
                .filter_map(Result::ok)
                .filter(|e| e.file_type().is_file() && is_audio(e.path()))
                .map(|e| e.path().to_string_lossy().into_owned())
                .collect();
            found.sort();
            out.extend(found);
        } else if is_audio(path) {
            out.push(p.clone());
        }
    }
    // The same file can be reached twice (a folder and its subfolder).
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

fn file_stem(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn read_meta(path: &str) -> TrackMeta {
    let p = Path::new(path);
    let mut meta = TrackMeta {
        path: path.to_string(),
        title: file_stem(p),
        artist: None,
        album: None,
        track_no: None,
        duration: None,
        bitrate: None,
        sample_rate: None,
        format: p.extension().map(|e| e.to_string_lossy().to_ascii_uppercase()),
    };
    // Cover art is skipped here: it is loaded on demand through the cover:// protocol.
    let opts = lofty::config::ParseOptions::new().read_cover_art(false);
    let Ok(tagged) = lofty::probe::Probe::open(p).and_then(|pr| pr.options(opts).read()) else { return meta };
    let props = tagged.properties();
    let d = props.duration().as_secs_f64();
    meta.duration = (d > 0.0).then_some(d);
    meta.bitrate = props.audio_bitrate();
    meta.sample_rate = props.sample_rate();
    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
        if let Some(t) = tag.title().filter(|t| !t.trim().is_empty()) {
            meta.title = t.into_owned();
        }
        meta.artist = tag.artist().map(|s| s.into_owned());
        meta.album = tag.album().map(|s| s.into_owned());
        meta.track_no = tag.track();
    }
    meta
}

/// Embedded cover art, or a cover image in the same folder: (mime, bytes).
pub fn cover_bytes(path: &str) -> Option<(String, Vec<u8>)> {
    let p = Path::new(path);
    let opts = lofty::config::ParseOptions::new().read_properties(false);
    if let Ok(tagged) = lofty::probe::Probe::open(p).and_then(|pr| pr.options(opts).read()) {
        for tag in tagged.tags() {
            if let Some(pic) = tag.pictures().first() {
                let mime = pic.mime_type().map(|m| m.as_str().to_string()).unwrap_or_else(|| "image/jpeg".into());
                return Some((mime, pic.data().to_vec()));
            }
        }
    }
    let dir = p.parent()?;
    for name in ["cover.jpg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "Cover.jpg", "Folder.jpg", "Front.jpg", "AlbumArt.jpg"] {
        if let Ok(bytes) = std::fs::read(dir.join(name)) {
            let mime = if name.ends_with("png") { "image/png" } else { "image/jpeg" };
            return Some((mime.into(), bytes));
        }
    }
    None
}

/// Cover art as a data URL (used for the desktop media widget).
pub fn cover(path: &str) -> Option<String> {
    let (mime, bytes) = cover_bytes(path)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

const MAX_IMAGE_BYTES: u64 = 40 * 1024 * 1024;

/// The picture type, going by the file's first bytes rather than its name.
fn image_mime(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'B', b'M', ..] => Some("image/bmp"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// A picture file as a data URL, for playlist covers.
pub fn read_image(path: &str) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_IMAGE_BYTES {
        return Err("picture is too large".into());
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mime = image_mime(&bytes).ok_or("not a picture")?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[cfg(test)]
mod image_tests {
    use super::image_mime;

    #[test]
    fn only_pictures_are_accepted() {
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(image_mime(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(image_mime(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_mime(b"RIFF\0\0\0\0WAVEfmt "), None);
        assert_eq!(image_mime(b"root:x:0:0"), None);
        assert_eq!(image_mime(b""), None);
    }
}

// ---------------------------------------------------------------------------
// Bulk import with progress, for whole music collections
// ---------------------------------------------------------------------------

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: &'static str,
    pub done: usize,
    pub total: usize,
}

/// Walks folders, reporting how many audio files have been found so far.
pub fn scan_with_progress(paths: &[String], cancel: &AtomicBool, report: impl Fn(Progress)) -> Vec<String> {
    let mut out = Vec::new();
    let mut last = Instant::now();
    for p in paths {
        let path = Path::new(p);
        if path.is_dir() {
            let mut found = Vec::new();
            for e in WalkDir::new(path).follow_links(true).into_iter().filter_map(Result::ok) {
                if cancel.load(Ordering::Relaxed) {
                    return Vec::new();
                }
                if e.file_type().is_file() && is_audio(e.path()) {
                    found.push(e.path().to_string_lossy().into_owned());
                    if last.elapsed() > Duration::from_millis(120) {
                        last = Instant::now();
                        report(Progress { phase: "scanning", done: out.len() + found.len(), total: 0 });
                    }
                }
            }
            found.sort();
            out.extend(found);
        } else if is_audio(path) {
            out.push(p.clone());
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// Reads tags for many files on all CPU cores, keeping the input order.
pub fn read_meta_bulk(files: Vec<String>, cancel: Arc<AtomicBool>, report: impl Fn(Progress) + Sync) -> Vec<TrackMeta> {
    let total = files.len();
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 12);
    let mut slots: Vec<Option<TrackMeta>> = (0..total).map(|_| None).collect();
    let slots_ptr = parking_lot::Mutex::new(&mut slots);
    std::thread::scope(|scope| {
        let (tx, rx) = std::sync::mpsc::channel::<(usize, TrackMeta)>();
        for _ in 0..workers {
            let tx = tx.clone();
            let (next, files, cancel) = (&next, &files, &cancel);
            scope.spawn(move || loop {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= total {
                    break;
                }
                if tx.send((i, read_meta(&files[i]))).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        let mut last = Instant::now();
        let mut guard = slots_ptr.lock();
        for (i, m) in rx {
            guard[i] = Some(m);
            let d = done.fetch_add(1, Ordering::Relaxed) + 1;
            if last.elapsed() > Duration::from_millis(100) {
                last = Instant::now();
                report(Progress { phase: "reading", done: d, total });
            }
        }
    });
    report(Progress { phase: "reading", done: done.load(Ordering::Relaxed), total });
    slots.into_iter().flatten().collect()
}
