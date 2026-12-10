mod audio;
mod library;
mod media;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use audio::analyzer::Analyzer;
use audio::engine::{Engine, Event, PlayState, Status};
use audio::eq::EqParams;
use library::TrackMeta;
use media::Media;

#[derive(Clone, Serialize)]
struct Frame {
    #[serde(flatten)]
    status: Status,
    spectrum: Vec<f32>,
    wave: Vec<f32>,
}

#[tauri::command]
fn player_load(engine: State<Engine>, path: String, autoplay: bool) {
    engine.load(PathBuf::from(path), autoplay);
}
#[tauri::command]
fn player_play(engine: State<Engine>) {
    engine.play();
}
#[tauri::command]
fn player_pause(engine: State<Engine>) {
    engine.pause();
}
#[tauri::command]
fn player_stop(engine: State<Engine>) {
    engine.stop();
}
#[tauri::command]
fn player_seek(engine: State<Engine>, seconds: f64) {
    engine.seek(seconds);
}
#[tauri::command]
fn player_set_volume(engine: State<Engine>, volume: f32) {
    engine.set_volume(volume);
}
#[tauri::command]
fn player_set_eq(engine: State<Engine>, eq: EqParams) {
    engine.set_eq(eq);
}
#[tauri::command]
async fn media_set_track(app: AppHandle, title: String, artist: Option<String>, album: Option<String>, duration: Option<f64>, path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let cover = library::cover(&path).and_then(|c| media::cover_file(&app, &c));
        app.state::<Media>().set_metadata(&title, artist.as_deref(), album.as_deref(), duration, cover.as_deref());
    })
    .await;
}
#[tauri::command]
fn media_set_volume(media: State<Media>, volume: f64) {
    media.set_volume(volume);
}

#[tauri::command]
fn player_status(engine: State<Engine>) -> Status {
    engine.status()
}

/// Files or folders passed on the command line ("Open with Llamp").
#[tauri::command]
fn startup_paths() -> Vec<String> {
    std::env::args().skip(1).filter(|a| !a.starts_with('-') && std::path::Path::new(a).exists()).collect()
}

#[tauri::command]
async fn library_scan(paths: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || library::scan(&paths)).await.unwrap_or_default()
}
#[tauri::command]
async fn library_read_meta(paths: Vec<String>) -> Vec<TrackMeta> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| library::read_meta(p)).collect())
        .await
        .unwrap_or_default()
}
#[tauri::command]
async fn library_cover(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || library::cover(&path)).await.ok().flatten()
}

/// Streams playback position and visualizer data to the UI at ~60 fps.
fn spawn_frame_emitter(app: AppHandle) {
    thread::Builder::new()
        .name("llamp-frames".into())
        .spawn(move || {
            let mut analyzer = Analyzer::new();
            let mut samples = Vec::with_capacity(audio::engine::SCOPE_LEN);
            let mut idle_frames = 0u32;
            loop {
                thread::sleep(Duration::from_millis(16));
                let engine = app.state::<Engine>();
                let shared = engine.shared();
                let status = shared.status();
                app.state::<Media>().update(status.state, status.position);
                let playing = status.state == PlayState::Playing;
                // When not playing, send a few decaying frames and then slow down.
                if !playing {
                    idle_frames += 1;
                    if idle_frames > 30 && idle_frames % 15 != 0 {
                        continue;
                    }
                } else {
                    idle_frames = 0;
                }
                let (spectrum, wave) = if playing {
                    samples.clear();
                    samples.extend(shared.scope.lock().iter().copied());
                    let rate = shared.device_rate.load(Ordering::Relaxed) as f32;
                    (analyzer.spectrum(&samples, rate), Analyzer::waveform(&samples))
                } else {
                    (vec![0.0; audio::analyzer::BANDS], vec![0.0; audio::analyzer::WAVE_POINTS])
                };
                let _ = app.emit("player://frame", Frame { status, spectrum, wave });
            }
        })
        .expect("spawn frame thread");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let engine = Engine::new(move |ev| {
                let _ = match ev {
                    Event::Ended => handle.emit("player://ended", ()),
                    Event::Error(msg) => handle.emit("player://error", msg),
                };
            });
            app.manage(engine);
            app.manage(Media::new(app.handle()));
            spawn_frame_emitter(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            player_load,
            player_play,
            player_pause,
            player_stop,
            player_seek,
            player_set_volume,
            player_set_eq,
            player_status,
            library_scan,
            library_read_meta,
            library_cover,
            startup_paths,
            media_set_track,
            media_set_volume,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[doc(hidden)]
pub mod test_support {
    pub use crate::audio::engine::{Engine, Event};
}
