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
    };
    let Ok(tagged) = lofty::read_from_path(p) else { return meta };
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

/// Returns embedded cover art (or a cover image in the same folder) as a data URL.
pub fn cover(path: &str) -> Option<String> {
    let p = Path::new(path);
    if let Ok(tagged) = lofty::read_from_path(p) {
        for tag in tagged.tags() {
            if let Some(pic) = tag.pictures().first() {
                let mime = pic.mime_type().map(|m| m.as_str().to_string()).unwrap_or_else(|| "image/jpeg".into());
                return Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(pic.data())));
            }
        }
    }
    let dir = p.parent()?;
    for name in ["cover.jpg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "Cover.jpg", "Folder.jpg"] {
        let f = dir.join(name);
        if let Ok(bytes) = std::fs::read(&f) {
            let mime = if name.ends_with("png") { "image/png" } else { "image/jpeg" };
            return Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
        }
    }
    None
}
