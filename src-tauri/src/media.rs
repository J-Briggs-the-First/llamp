//! System media controls: MPRIS on Linux (media keys, GNOME/KDE panels,
//! MPRIS controller apps), System Media Transport Controls on Windows (media
//! keys, volume flyout, lock screen). macOS Now Playing can follow.

use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use parking_lot::Mutex;
use serde::Serialize;
use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig, SeekDirection};
use tauri::{AppHandle, Emitter, Manager};

use crate::audio::engine::PlayState;

#[derive(Clone, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Control {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Stop,
    SeekBy { seconds: f64 },
    SetPosition { seconds: f64 },
    SetVolume { volume: f64 },
}

pub struct Media {
    controls: Mutex<Option<MediaControls>>,
    last: Mutex<(Option<PlayState>, f64)>,
}

impl Media {
    pub fn new(app: &AppHandle) -> Self {
        // Windows ties media controls to a window; without one souvlaki panics.
        #[cfg(windows)]
        let hwnd = match app.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
            Some(h) => Some(h.0),
            None => {
                eprintln!("[llamp] media controls unavailable: no main window");
                return Self { controls: Mutex::new(None), last: Mutex::new((None, 0.0)) };
            }
        };
        #[cfg(not(windows))]
        let hwnd = None;
        let config = PlatformConfig { display_name: "Llamp", dbus_name: "llamp", hwnd };
        let controls = match MediaControls::new(config) {
            Ok(mut c) => {
                let handle = app.clone();
                let res = c.attach(move |ev| {
                    let ctl = match ev {
                        MediaControlEvent::Play => Control::Play,
                        MediaControlEvent::Pause => Control::Pause,
                        MediaControlEvent::Toggle => Control::Toggle,
                        MediaControlEvent::Next => Control::Next,
                        MediaControlEvent::Previous => Control::Previous,
                        MediaControlEvent::Stop => Control::Stop,
                        MediaControlEvent::Seek(d) => Control::SeekBy { seconds: dir(d) * 5.0 },
                        MediaControlEvent::SeekBy(d, by) => Control::SeekBy { seconds: dir(d) * by.as_secs_f64() },
                        MediaControlEvent::SetPosition(MediaPosition(p)) => Control::SetPosition { seconds: p.as_secs_f64() },
                        MediaControlEvent::SetVolume(v) => Control::SetVolume { volume: v.clamp(0.0, 1.0) },
                        MediaControlEvent::Raise => {
                            if let Some(w) = handle.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                            return;
                        }
                        MediaControlEvent::Quit => {
                            handle.exit(0);
                            return;
                        }
                        _ => return,
                    };
                    let _ = handle.emit("media://control", ctl);
                });
                match res {
                    Ok(()) => Some(c),
                    Err(e) => {
                        eprintln!("[llamp] media controls unavailable: {e:?}");
                        None
                    }
                }
            }
            Err(e) => {
                eprintln!("[llamp] media controls unavailable: {e:?}");
                None
            }
        };
        Self { controls: Mutex::new(controls), last: Mutex::new((None, 0.0)) }
    }

    pub fn set_metadata(&self, title: &str, artist: Option<&str>, album: Option<&str>, duration: Option<f64>, cover_url: Option<&str>) {
        if let Some(c) = self.controls.lock().as_mut() {
            let _ = c.set_metadata(MediaMetadata {
                title: Some(title),
                artist,
                album,
                cover_url,
                duration: duration.filter(|d| d.is_finite() && *d > 0.0).map(Duration::from_secs_f64),
            });
        }
    }

    /// Only MPRIS has a per-player volume.
    #[cfg(target_os = "linux")]
    pub fn set_volume(&self, v: f64) {
        if let Some(c) = self.controls.lock().as_mut() {
            let _ = c.set_volume(v);
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub fn set_volume(&self, _v: f64) {}

    /// Called ~60x a second; only talks to the system when the state changes,
    /// the position jumps (seek), or once a second while playing.
    pub fn update(&self, state: PlayState, position: f64) {
        let mut last = self.last.lock();
        let (prev_state, prev_pos) = *last;
        let jumped = (position - prev_pos).abs() > 1.5 || position + 0.5 < prev_pos;
        let tick = state == PlayState::Playing && (position - prev_pos).abs() >= 1.0;
        if prev_state == Some(state) && !jumped && !tick {
            return;
        }
        *last = (Some(state), position);
        drop(last);
        let progress = Some(MediaPosition(Duration::from_secs_f64(position.max(0.0))));
        let pb = match state {
            PlayState::Playing => MediaPlayback::Playing { progress },
            PlayState::Paused => MediaPlayback::Paused { progress },
            PlayState::Stopped => MediaPlayback::Stopped,
        };
        if let Some(c) = self.controls.lock().as_mut() {
            let _ = c.set_playback(pb);
        }
    }
}

fn dir(d: SeekDirection) -> f64 {
    match d {
        SeekDirection::Forward => 1.0,
        SeekDirection::Backward => -1.0,
    }
}

/// Writes a data-URL cover to the cache folder so desktop shells can show it.
pub fn cover_file(app: &AppHandle, data_url: &str) -> Option<String> {
    let (head, b64) = data_url.split_once(',')?;
    let ext = if head.contains("png") { "png" } else { "jpg" };
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let dir: PathBuf = app.path().app_cache_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("now-playing.{ext}"));
    std::fs::write(&path, bytes).ok()?;
    Some(format!("file://{}", path.display()))
}
