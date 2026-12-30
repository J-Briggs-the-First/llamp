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
    /// Every local entry in playlist order, found or not, with what the file says about it.
    pub entries: Vec<Entry>,
}

#[derive(Debug, Serialize, Default, Clone)]
pub struct Entry {
    pub path: String,
    pub exists: bool,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub duration: Option<f64>,
}

#[derive(Default, Clone)]
struct Info {
    title: Option<String>,
    artist: Option<String>,
    duration: Option<f64>,
}

/// "#EXTINF:123,Artist - Title" (or PLS "Title1=Artist - Title").
fn label_info(label: &str, secs: Option<f64>) -> Info {
    let label = label.trim();
    let (artist, title) = match label.split_once(" - ") {
        Some((a, t)) => (Some(a.trim().to_string()), t.trim().to_string()),
        None => (None, label.to_string()),
    };
    Info { title: (!title.is_empty()).then_some(title), artist: artist.filter(|a| !a.is_empty()), duration: secs.filter(|d| *d > 0.0) }
}

fn tag(chunk: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    chunk.split_once(&open).and_then(|(_, r)| r.split_once(&close)).map(|(t, _)| xml_unescape(t.trim()))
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
        let rest = percent_decode_str(rest).decode_utf8_lossy().into_owned();
        if cfg!(windows) { windows_file_url(&rest) } else { rest }
    } else if entry.contains("://") {
        return None; // streams and web URLs are not imported
    } else {
        entry.replace('\\', "/")
    };
    let p = PathBuf::from(&raw);
    let p = if p.is_absolute() { p } else { base.join(p) };
    #[cfg(windows)]
    let p = tidy(p);
    Some(p)
}

/// What follows "file://" on Windows: "/C:/Music/a.mp3" or "server/share/a.mp3".
fn windows_file_url(rest: &str) -> String {
    let drive = |s: &str| s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.as_bytes().get(1) == Some(&b':');
    match rest.strip_prefix('/') {
        Some(r) if drive(r) => r.to_string(),
        None if !drive(rest) => format!("//{rest}"),
        _ => rest.to_string(),
    }
}

/// Spells a path the way folder scanning does (backslashes, no "..", letter case
/// as on disk), so a playlist entry and a library song compare equal.
#[cfg(windows)]
fn tidy(p: PathBuf) -> PathBuf {
    use std::path::Component;
    // Components keep a "//nas/music" prefix as written, so turn the slashes first.
    let p = PathBuf::from(p.to_string_lossy().replace('/', "\\"));
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    let Ok(real) = std::fs::canonicalize(&out) else { return out };
    // Only the spelling is taken from the real path, from the file name upwards. Where the two
    // part ways (a link, a mapped drive, a short "RUNNER~1" name) the path stays as given.
    let mut names: Vec<_> = out.components().map(|c| c.as_os_str().to_os_string()).collect();
    for (mine, disk) in names.iter_mut().rev().zip(real.components().rev()) {
        let Component::Normal(disk) = disk else { break };
        if mine.to_string_lossy().to_lowercase() != disk.to_string_lossy().to_lowercase() {
            break;
        }
        *mine = disk.to_os_string();
    }
    if let Some(drive) = names.first_mut().filter(|n| n.to_string_lossy().ends_with(':')) {
        drive.make_ascii_uppercase();
    }
    names.iter().collect()
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn entries(text: &str, ext: &str) -> (Option<String>, Vec<(String, Info)>) {
    match ext {
        "pls" => {
            use std::collections::BTreeMap;
            let mut files: BTreeMap<u32, (String, Info)> = BTreeMap::new();
            let mut titles: BTreeMap<u32, String> = BTreeMap::new();
            let mut lens: BTreeMap<u32, f64> = BTreeMap::new();
            for l in text.lines() {
                let l = l.trim();
                let Some((k, v)) = l.split_once('=') else { continue };
                let k = k.trim().to_ascii_lowercase();
                let num = |p: &str| k.strip_prefix(p).and_then(|n| n.parse::<u32>().ok());
                if let Some(n) = num("file") {
                    files.insert(n, (v.trim().to_string(), Info::default()));
                } else if let Some(n) = num("title") {
                    titles.insert(n, v.trim().to_string());
                } else if let Some(n) = num("length") {
                    if let Ok(d) = v.trim().parse() {
                        lens.insert(n, d);
                    }
                }
            }
            let list = files
                .into_iter()
                .map(|(n, (f, _))| {
                    let info = titles.get(&n).map(|t| label_info(t, lens.get(&n).copied())).unwrap_or_default();
                    (f, info)
                })
                .collect();
            (None, list)
        }
        "xspf" => {
            let head = text.split("<trackList>").next().unwrap_or(text);
            let title = tag(head, "title");
            let list = text
                .split("<track>")
                .skip(1)
                .filter_map(|chunk| {
                    let chunk = chunk.split("</track>").next().unwrap_or(chunk);
                    let loc = tag(chunk, "location")?;
                    let info = Info {
                        title: tag(chunk, "title"),
                        artist: tag(chunk, "creator"),
                        duration: tag(chunk, "duration").and_then(|d| d.parse::<f64>().ok()).map(|ms| ms / 1000.0),
                    };
                    Some((loc, info))
                })
                .collect();
            (title, list)
        }
        _ => {
            let mut name = None;
            let mut out = Vec::new();
            let mut pending = Info::default();
            for l in text.lines() {
                let l = l.trim().trim_start_matches('\u{feff}');
                if let Some(n) = l.strip_prefix("#PLAYLIST:") {
                    name = Some(n.trim().to_string());
                } else if let Some(rest) = l.strip_prefix("#EXTINF:") {
                    let (secs, label) = rest.split_once(',').unwrap_or((rest, ""));
                    // "#EXTINF:123 tvg-id=..." attributes may follow the number.
                    let secs = secs.split_whitespace().next().and_then(|n| n.parse::<f64>().ok());
                    pending = label_info(label, secs);
                } else if !l.is_empty() && !l.starts_with('#') {
                    out.push((l.to_string(), std::mem::take(&mut pending)));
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
    let mut found = Vec::new();
    for (e, info) in list {
        let Some(p) = resolve(&e, base) else {
            missing.push(e);
            continue;
        };
        let exists = p.is_file();
        let path = p.to_string_lossy().into_owned();
        if exists {
            paths.push(path.clone());
        } else {
            missing.push(e);
        }
        found.push(Entry { path, exists, title: info.title, artist: info.artist, duration: info.duration });
    }
    let name = title
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported".into()));
    Ok(Imported { name, paths, missing, entries: found })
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
    fn windows_file_urls() {
        assert_eq!(windows_file_url("/C:/Music/a.mp3"), "C:/Music/a.mp3");
        assert_eq!(windows_file_url("C:/Music/a.mp3"), "C:/Music/a.mp3");
        assert_eq!(windows_file_url("nas/music/a.mp3"), "//nas/music/a.mp3");
    }

    #[cfg(windows)]
    #[test]
    fn windows_entries_match_scanned_paths() {
        let dir = std::env::temp_dir().join("llamp-pl-win");
        let music = dir.join("Music");
        std::fs::create_dir_all(&music).unwrap();
        std::fs::write(music.join("Song.mp3"), b"x").unwrap();
        let scanned = crate::library::scan(&[music.to_string_lossy().into_owned()]);
        let base = music.as_path();
        let full = scanned[0].clone();
        for entry in [
            "Song.mp3".to_string(),
            r"..\Music\Song.mp3".into(),
            "./song.MP3".into(),
            full.clone(),
            full.replacen("C:", "c:", 1),
            full[2..].to_string(), // "\Users\..." without the drive
            format!("file:///{}", full.replace('\\', "/")),
        ] {
            assert_eq!(resolve(&entry, base).unwrap().to_string_lossy(), full, "{entry}");
        }
        assert_eq!(resolve("file://nas/music/a.mp3", base).unwrap().to_string_lossy(), r"\\nas\music\a.mp3");
    }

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
        // The missing local file is kept (greyed out in the UI); the web stream is not.
        assert_eq!(m.entries.len(), 3);
        assert!(!m.entries[2].exists);
        assert_eq!(m.entries[0].title.as_deref(), Some("A"));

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
