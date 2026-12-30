mod audio;
pub mod library;
mod media;
mod playlists;
mod spotify;
mod spotify_player;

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
use spotify_player::{Remote, Song};

#[derive(Clone, Serialize)]
struct Frame {
    #[serde(flatten)]
    status: Status,
    spectrum: Vec<f32>,
    wave: Vec<f32>,
}

// Playback commands go to whichever side has the current song: the local
// engine, or the Spotify app for songs that aren't on this computer.
#[tauri::command]
async fn player_load(app: AppHandle, path: String, autoplay: bool) -> Result<(), String> {
    spotify_player::load_local(&app, PathBuf::from(path), autoplay).await;
    Ok(())
}
#[tauri::command]
fn player_load_spotify(engine: State<Engine>, remote: State<Remote>, uri: String, title: String, duration: Option<f64>, autoplay: bool) {
    engine.stop();
    remote.load(Song { uri, title, duration }, autoplay);
}
#[tauri::command]
fn player_play(engine: State<Engine>, remote: State<Remote>) {
    if remote.active() { remote.play() } else { engine.play() }
}
#[tauri::command]
fn player_pause(engine: State<Engine>, remote: State<Remote>) {
    if remote.active() { remote.pause() } else { engine.pause() }
}
#[tauri::command]
fn player_stop(engine: State<Engine>, remote: State<Remote>) {
    remote.stop();
    engine.stop();
}
#[tauri::command]
fn player_seek(engine: State<Engine>, remote: State<Remote>, seconds: f64) {
    if remote.active() { remote.seek(seconds) } else { engine.seek(seconds) }
}
#[tauri::command]
fn player_set_volume(engine: State<Engine>, remote: State<Remote>, volume: f32) {
    engine.set_volume(volume);
    remote.set_volume(volume);
}
#[tauri::command]
fn player_set_balance(engine: State<Engine>, balance: f32) {
    engine.set_balance(balance);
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
async fn playlist_import(path: String) -> Result<playlists::Imported, String> {
    tauri::async_runtime::spawn_blocking(move || playlists::import(std::path::Path::new(&path)).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
fn playlist_export(path: String, name: String, tracks: Vec<playlists::ExportTrack>) -> Result<(), String> {
    playlists::export_m3u(std::path::Path::new(&path), &name, &tracks).map_err(|e| e.to_string())
}

#[tauri::command]
fn spotify_status(app: AppHandle) -> spotify::Status {
    spotify::status(&app)
}
#[tauri::command]
async fn spotify_connect(app: AppHandle, client_id: String) -> Result<spotify::Status, String> {
    spotify::connect(app, client_id).await
}
#[tauri::command]
fn spotify_disconnect(app: AppHandle) -> Result<(), String> {
    spotify::disconnect(&app)
}
#[tauri::command]
async fn spotify_playlists(app: AppHandle) -> Result<Vec<spotify::PlaylistInfo>, String> {
    spotify::playlists(app).await
}
#[tauri::command]
async fn spotify_playlist_tracks(app: AppHandle, id: String) -> Result<Vec<spotify::SpotifyTrack>, String> {
    spotify::playlist_tracks(app, id).await
}
#[tauri::command]
async fn spotify_search(app: AppHandle, title: String, artist: String) -> Result<Vec<spotify::SpotifyTrack>, String> {
    spotify::search(app, title, artist).await
}
#[tauri::command]
fn spotify_open(app: AppHandle, uri: String) -> Result<(), String> {
    spotify::open_uri(&app, &uri)
}

#[tauri::command]
fn player_status(engine: State<Engine>, remote: State<Remote>) -> Status {
    remote.status(engine.status())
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
/// Cancels a running bulk import.
struct ImportCancel(std::sync::Arc<std::sync::atomic::AtomicBool>);

#[tauri::command]
async fn library_scan_bulk(app: AppHandle, paths: Vec<String>) -> Vec<String> {
    let cancel = app.state::<ImportCancel>().0.clone();
    cancel.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        library::scan_with_progress(&paths, &cancel, |p| {
            let _ = app.emit("library://progress", p);
        })
    })
    .await
    .unwrap_or_default()
}
#[tauri::command]
async fn library_read_meta_bulk(app: AppHandle, paths: Vec<String>) -> Vec<TrackMeta> {
    let cancel = app.state::<ImportCancel>().0.clone();
    cancel.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        library::read_meta_bulk(paths, cancel, |p| {
            let _ = app.emit("library://progress", p);
        })
    })
    .await
    .unwrap_or_default()
}
/// Which of these files no longer exist (moved, renamed, or on a drive that isn't mounted).
#[tauri::command]
async fn library_gone(paths: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || paths.into_iter().filter(|p| !std::path::Path::new(p).is_file()).collect())
        .await
        .unwrap_or_default()
}
#[tauri::command]
fn library_cancel(cancel: State<ImportCancel>) {
    cancel.0.store(true, Ordering::Relaxed);
}

/// The library (playlists, history, queue) lives in a file: it can be far
/// larger than browser storage allows.
fn state_file(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("library.json"))
}
#[tauri::command]
async fn state_load(app: AppHandle) -> Option<String> {
    let p = state_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || std::fs::read_to_string(p).ok()).await.ok().flatten()
}
#[tauri::command]
async fn state_save(app: AppHandle, json: String) -> Result<(), String> {
    let p = state_file(&app).ok_or("no data folder")?;
    tauri::async_runtime::spawn_blocking(move || {
        let tmp = p.with_extension("json.tmp");
        std::fs::write(&tmp, json).and_then(|_| std::fs::rename(&tmp, &p)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn library_cover(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || library::cover(&path)).await.ok().flatten()
}

#[tauri::command]
async fn image_read(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || library::read_image(&path)).await.map_err(|e| e.to_string())?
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
                let remote = app.state::<Remote>();
                let status = remote.status(shared.status());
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
                // Spotify plays its own audio, so there is nothing to analyse for those songs.
                let (spectrum, wave) = if playing && !remote.active() {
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
        .manage(ImportCancel(Default::default()))
        // cover://localhost/<path> serves album art straight from the file, so
        // the UI can lazy-load thousands of covers without holding them in memory.
        .register_asynchronous_uri_scheme_protocol("cover", |_ctx, req, responder| {
            let raw = req.uri().path().trim_start_matches('/').to_string();
            std::thread::spawn(move || {
                let path = percent_encoding::percent_decode_str(&raw).decode_utf8_lossy().into_owned();
                // Windows paths ("C:\\Music", "\\\\nas\\music") are already absolute.
                let path = if cfg!(windows) || path.starts_with('/') { path } else { format!("/{path}") };
                let res = match library::cover_bytes(&path) {
                    Some((mime, bytes)) => tauri::http::Response::builder()
                        .header("Content-Type", mime)
                        .header("Cache-Control", "max-age=86400")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes),
                    None => tauri::http::Response::builder().status(404).body(Vec::new()),
                };
                responder.respond(res.unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
            });
        })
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
            app.manage(Remote::new(app.handle()));
            spawn_frame_emitter(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            player_load,
            player_load_spotify,
            player_play,
            player_pause,
            player_stop,
            player_seek,
            player_set_volume,
            player_set_balance,
            player_set_eq,
            player_status,
            library_scan,
            library_read_meta,
            library_cover,
            image_read,
            library_scan_bulk,
            library_read_meta_bulk,
            library_cancel,
            library_gone,
            state_load,
            state_save,
            startup_paths,
            media_set_track,
            media_set_volume,
            playlist_import,
            playlist_export,
            spotify_status,
            spotify_connect,
            spotify_disconnect,
            spotify_playlists,
            spotify_playlist_tracks,
            spotify_open,
            spotify_search,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, ev| {
            // Closing Llamp stops the music, wherever it was playing.
            if let tauri::RunEvent::Exit = ev {
                tauri::async_runtime::block_on(app.state::<Remote>().release());
            }
        });
}

#[doc(hidden)]
pub mod test_support {
    pub use crate::audio::engine::{Engine, Event};
    pub use crate::library;
}
