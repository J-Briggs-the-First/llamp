//! Reading and writing playlist files: M3U / M3U8, PLS and XSPF.

use std::path::{Path, PathBuf};

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct Imported {
    pub name: String,
    /// Entries that exist on disk, in playlist order.
    pub paths: Vec<String>,
    /// Entries that could not be found.
    pub missing: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct ExportTrack {
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub duration: Option<f64>,
}

/// Turns one playlist entry into an absolute path, if it is a local file.
fn resolve(entry: &str, base: &Path) -> Option<PathBuf> {
    let entry = entry.trim();
    if entry.is_empty() {
        return None;
    }
    let raw = if let Some(rest) = entry.strip_prefix("file://") {
        // file:///home/x or file://localhost/home/x
        let rest = rest.strip_prefix("localhost").unwrap_or(rest);
        percent_decode_str(rest).decode_utf8_lossy().into_owned()
    } else if entry.contains("://") {
        return None; // streams and web URLs are not imported
    } else {
        entry.replace('\\', "/")
    };
    let p = PathBuf::from(&raw);
    Some(if p.is_absolute() { p } else { base.join(p) })
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn entries(text: &str, ext: &str) -> (Option<String>, Vec<String>) {
    match ext {
        "pls" => {
            let mut files: Vec<(u32, String)> = text
                .lines()
                .filter_map(|l| {
                    let l = l.trim();
                    let rest = l.strip_prefix("File").or_else(|| l.strip_prefix("file"))?;
                    let (n, v) = rest.split_once('=')?;
                    Some((n.trim().parse().ok()?, v.trim().to_string()))
                })
                .collect();
            files.sort_by_key(|(n, _)| *n);
            (None, files.into_iter().map(|(_, v)| v).collect())
        }
        "xspf" => {
            let title = text.split_once("<title>").and_then(|(_, r)| r.split_once("</title>")).map(|(t, _)| xml_unescape(t.trim()));
            let locs = text
                .split("<location>")
                .skip(1)
                .filter_map(|chunk| chunk.split_once("</location>").map(|(l, _)| xml_unescape(l.trim())))
                .collect();
            (title, locs)
        }
        _ => {
            let mut name = None;
            let mut out = Vec::new();
            for l in text.lines() {
                let l = l.trim().trim_start_matches('\u{feff}');
                if let Some(n) = l.strip_prefix("#PLAYLIST:") {
                    name = Some(n.trim().to_string());
                } else if !l.is_empty() && !l.starts_with('#') {
                    out.push(l.to_string());
                }
            }
            (name, out)
        }
    }
}

pub fn import(path: &Path) -> anyhow::Result<Imported> {
    let bytes = std::fs::read(path)?;
    // .m3u is often Latin-1 on older files; fall back gracefully.
    let text = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => e.into_bytes().iter().map(|&b| b as char).collect(),
    };
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("m3u").to_ascii_lowercase();
    let base = path.parent().unwrap_or(Path::new("/"));
    let (title, list) = entries(&text, &ext);
    let mut paths = Vec::new();
    let mut missing = Vec::new();
    for e in list {
        match resolve(&e, base) {
            Some(p) if p.is_file() => paths.push(p.to_string_lossy().into_owned()),
            _ => missing.push(e),
        }
    }
    let name = title
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported".into()));
    Ok(Imported { name, paths, missing })
}

pub fn export_m3u(path: &Path, name: &str, tracks: &[ExportTrack]) -> anyhow::Result<()> {
    let mut out = String::from("#EXTM3U\n");
    out.push_str(&format!("#PLAYLIST:{name}\n"));
    for t in tracks {
        if t.path.starts_with("spotify:") {
            continue;
        }
        let secs = t.duration.map(|d| d.round() as i64).unwrap_or(-1);
        let label = match &t.artist {
            Some(a) if !a.is_empty() => format!("{a} - {}", t.title),
            _ => t.title.clone(),
        };
        out.push_str(&format!("#EXTINF:{secs},{label}\n{}\n", t.path));
    }
    std::fs::write(path, out)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_all_formats() {
        let dir = std::env::temp_dir().join("llamp-pl-test");
        let music = dir.join("My Music");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::write(music.join("a song.mp3"), b"x").unwrap();
        std::fs::write(music.join("b.flac"), b"x").unwrap();

        std::fs::write(dir.join("one.m3u8"), "#EXTM3U\n#EXTINF:10,A\nMy Music/a song.mp3\n#EXTINF:5,B\nMy Music/b.flac\nnope.mp3\nhttp://radio/stream\n").unwrap();
        let m = import(&dir.join("one.m3u8")).unwrap();
        assert_eq!(m.name, "one");
        assert_eq!(m.paths.len(), 2);
        assert_eq!(m.missing.len(), 2);

        std::fs::write(dir.join("two.pls"), "[playlist]\nFile2=My Music/b.flac\nFile1=My Music/a song.mp3\nNumberOfEntries=2\n").unwrap();
        let p = import(&dir.join("two.pls")).unwrap();
        assert!(p.paths[0].ends_with("a song.mp3"));

        let abs = music.join("a song.mp3").to_string_lossy().replace(' ', "%20");
        std::fs::write(dir.join("three.xspf"), format!("<playlist><title>Road &amp; Trip</title><trackList><track><location>file://{abs}</location></track></trackList></playlist>")).unwrap();
        let x = import(&dir.join("three.xspf")).unwrap();
        assert_eq!(x.name, "Road & Trip");
        assert_eq!(x.paths.len(), 1);

        let out = dir.join("out.m3u8");
        export_m3u(&out, "Mix", &[ExportTrack { path: m.paths[0].clone(), title: "A".into(), artist: Some("X".into()), duration: Some(10.2) }]).unwrap();
        let back = import(&out).unwrap();
        assert_eq!(back.name, "Mix");
        assert_eq!(back.paths, vec![m.paths[0].clone()]);
    }
}
