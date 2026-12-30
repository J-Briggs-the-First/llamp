//! Plays songs that aren't on this computer through the person's own Spotify app.
//!
//! Llamp never receives Spotify's audio: it tells the Spotify app (over the Web
//! API, Premium only) what to start, pause and seek, and keeps its own clock in
//! step so mixed playlists run straight through. Local and Spotify songs never
//! overlap: one side is always paused before the other starts.
//!
//! A single worker task sends every request in order, because Spotify does not
//! guarantee the order of concurrent player calls.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, oneshot};

use crate::audio::engine::{Engine, PlayState, Status};
use crate::spotify::{self, ApiError};

/// How often to check on the Spotify app while a song plays.
const POLL: Duration = Duration::from_secs(5);
/// Spotify can report the previous song or position for a moment after a command.
const SETTLE: f64 = 4.0;
/// Stop this close to the end, before Spotify's autoplay starts something else.
const END_MARGIN: f64 = 0.25;
/// Within this many seconds of the end, a changed or reset song means it finished.
const END_ZONE: f64 = 6.0;
const WAKE_TIMEOUT: Duration = Duration::from_secs(25);
/// After this long paused, stop asking Spotify whether it was resumed there.
const PAUSED_WATCH: Duration = Duration::from_secs(600);

#[derive(Clone, Debug)]
pub struct Song {
    pub uri: String,
    pub title: String,
    pub duration: Option<f64>,
}

enum Cmd {
    Load { epoch: u64, song: Song, autoplay: bool },
    Play,
    Pause,
    Seek(f64),
    Volume(f32),
    /// Pause Spotify and let go of it; replies once it is quiet.
    Release(Option<oneshot::Sender<()>>),
}

/// What the rest of the app sees.
struct Now {
    active: bool,
    state: PlayState,
    pos: f64,
    at: Instant,
    duration: Option<f64>,
    uri: String,
}

impl Now {
    fn position(&self) -> f64 {
        let p = if self.state == PlayState::Playing { self.pos + self.at.elapsed().as_secs_f64() } else { self.pos };
        self.duration.map_or(p, |d| p.min(d))
    }
    fn set(&mut self, state: PlayState, pos: f64) {
        self.state = state;
        self.pos = pos.max(0.0);
        self.at = Instant::now();
    }
}

pub struct Remote {
    now: Arc<Mutex<Now>>,
    /// Bumped by every load or stop, so a slow start can tell it was superseded.
    epoch: Arc<AtomicU64>,
    tx: mpsc::UnboundedSender<Cmd>,
}

impl Remote {
    pub fn new(app: &AppHandle) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let now = Arc::new(Mutex::new(Now { active: false, state: PlayState::Stopped, pos: 0.0, at: Instant::now(), duration: None, uri: String::new() }));
        let epoch = Arc::new(AtomicU64::new(0));
        let w = Worker { app: app.clone(), now: now.clone(), epoch: epoch.clone(), cur: None, sounding: false, next_poll: None, volume: None, volume_due: None };
        tauri::async_runtime::spawn(w.run(rx));
        Self { now, epoch, tx }
    }

    pub fn active(&self) -> bool {
        self.now.lock().active
    }

    /// The Spotify song's state in the engine's shape, or the engine's own.
    pub fn status(&self, local: Status) -> Status {
        let n = self.now.lock();
        if !n.active {
            return local;
        }
        let mut s = local;
        s.state = n.state;
        s.position = n.position();
        s.duration = n.duration;
        s.path = Some(n.uri.clone());
        s
    }

    pub fn load(&self, song: Song, autoplay: bool) {
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        {
            let mut n = self.now.lock();
            n.active = true;
            n.duration = song.duration;
            n.uri = song.uri.clone();
            n.set(if autoplay { PlayState::Stopped } else { PlayState::Paused }, 0.0);
        }
        let _ = self.tx.send(Cmd::Load { epoch, song, autoplay });
    }

    /// Hands playback back to the local engine. False when a newer song was
    /// chosen while waiting for Spotify to go quiet.
    pub async fn release(&self) -> bool {
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let was = std::mem::replace(&mut self.now.lock().active, false);
        if was {
            let (tx, rx) = oneshot::channel();
            let _ = self.tx.send(Cmd::Release(Some(tx)));
            let _ = tokio::time::timeout(Duration::from_secs(3), rx).await;
        }
        self.epoch.load(Ordering::SeqCst) == epoch
    }

    pub fn stop(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        self.now.lock().active = false;
        let _ = self.tx.send(Cmd::Release(None));
    }
    pub fn play(&self) {
        let _ = self.tx.send(Cmd::Play);
    }
    pub fn pause(&self) {
        let _ = self.tx.send(Cmd::Pause);
    }
    pub fn seek(&self, s: f64) {
        let _ = self.tx.send(Cmd::Seek(s));
    }
    pub fn set_volume(&self, v: f32) {
        let _ = self.tx.send(Cmd::Volume(v));
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Device {
    id: String,
    name: String,
    kind: String,
    active: bool,
    supports_volume: bool,
}

/// The song Llamp asked Spotify to play.
struct Current {
    song: Song,
    device: Option<Device>,
    /// Spotify may swap in the same recording under another id for the person's country.
    alias: Option<String>,
    /// Not (or no longer) loaded in Spotify: play has to start it again.
    detached: bool,
    last_cmd: Instant,
    paused_at: Option<Instant>,
}

/// One reading of the Spotify player.
#[derive(Clone, Debug, Default, PartialEq)]
struct Snapshot {
    uri: String,
    linked: Option<String>,
    title: String,
    playing: bool,
    progress: f64,
    duration: Option<f64>,
    image: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Verdict {
    /// Too soon after a command to trust.
    Wait,
    Sync,
    Ended,
    /// The person started something else in Spotify.
    TakenOver,
    /// Spotify was closed or went offline.
    Gone,
}

struct Expect<'a> {
    song: &'a Song,
    alias: Option<&'a str>,
    playing: bool,
    pos: f64,
    since_cmd: f64,
}

fn same_song(e: &Expect, s: &Snapshot) -> bool {
    let uri = e.song.uri.as_str();
    s.uri == uri
        || s.linked.as_deref() == Some(uri)
        || e.alias == Some(s.uri.as_str())
        || (s.title.eq_ignore_ascii_case(&e.song.title) && e.song.duration.zip(s.duration).is_some_and(|(a, b)| (a - b).abs() < 2.0))
}

fn judge(e: &Expect, snap: Option<&Snapshot>) -> Verdict {
    let settling = e.since_cmd < SETTLE;
    let near_end = e.song.duration.is_some_and(|d| e.pos >= d - END_ZONE);
    let Some(s) = snap else {
        return if settling { Verdict::Wait } else { Verdict::Gone };
    };
    if !same_song(e, s) {
        return match (settling, near_end && e.playing) {
            (true, _) => Verdict::Wait,
            (_, true) => Verdict::Ended,
            _ => Verdict::TakenOver,
        };
    }
    if settling && (s.playing != e.playing || (s.progress - e.pos).abs() > 3.0) {
        return Verdict::Wait;
    }
    if e.playing && near_end && !s.playing && s.progress < 1.5 {
        return Verdict::Ended;
    }
    Verdict::Sync
}

fn pick_device(list: &[Device], host: &str) -> Option<Device> {
    let computer = |d: &&Device| d.kind.eq_ignore_ascii_case("computer");
    list.iter()
        .find(|d| computer(d) && !host.is_empty() && d.name.eq_ignore_ascii_case(host))
        .or_else(|| list.iter().find(|d| computer(d) && d.active))
        .or_else(|| list.iter().find(computer))
        .cloned()
}

fn hostname() -> String {
    std::env::var("COMPUTERNAME").ok().or_else(|| std::fs::read_to_string("/proc/sys/kernel/hostname").ok()).unwrap_or_default().trim().to_string()
}

fn parse_devices(v: &Value) -> Vec<Device> {
    v["devices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| !d["is_restricted"].as_bool().unwrap_or(false))
        .filter_map(|d| {
            Some(Device {
                id: d["id"].as_str()?.to_string(),
                name: d["name"].as_str().unwrap_or("Spotify").to_string(),
                kind: d["type"].as_str().unwrap_or_default().to_string(),
                active: d["is_active"].as_bool().unwrap_or(false),
                supports_volume: d["supports_volume"].as_bool().unwrap_or(true),
            })
        })
        .collect()
}

fn parse_snapshot(v: &Value) -> Option<Snapshot> {
    let t = &v["item"];
    // Nothing loaded (or an advert or podcast, which has no track): treat as no reading / another song.
    if v.is_null() || (!t.is_object() && !v["is_playing"].as_bool().unwrap_or(false)) {
        return None;
    }
    Some(Snapshot {
        uri: t["uri"].as_str().unwrap_or_default().to_string(),
        linked: t["linked_from"]["uri"].as_str().map(String::from),
        title: t["name"].as_str().unwrap_or_default().to_string(),
        playing: v["is_playing"].as_bool().unwrap_or(false),
        progress: v["progress_ms"].as_f64().unwrap_or(0.0) / 1000.0,
        duration: t["duration_ms"].as_f64().map(|d| d / 1000.0),
        image: t["album"]["images"].as_array().and_then(|a| a.first()).and_then(|i| i["url"].as_str()).map(String::from),
    })
}

/// Extra details for the now-playing panel.
#[derive(Clone, Serialize)]
struct Details {
    uri: String,
    image: Option<String>,
    device: Option<String>,
}

struct Worker {
    app: AppHandle,
    now: Arc<Mutex<Now>>,
    epoch: Arc<AtomicU64>,
    cur: Option<Current>,
    /// Spotify is audibly playing something Llamp started.
    sounding: bool,
    next_poll: Option<Instant>,
    volume: Option<f32>,
    volume_due: Option<Instant>,
}

impl Worker {
    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Cmd>) {
        loop {
            let cmd = match self.deadline() {
                Some(at) => match tokio::time::timeout_at(at.into(), rx.recv()).await {
                    Ok(c) => c,
                    Err(_) => {
                        self.tick().await;
                        continue;
                    }
                },
                None => rx.recv().await,
            };
            match cmd {
                Some(c) => self.handle(c).await,
                None => return,
            }
        }
    }

    fn playing(&self) -> bool {
        self.cur.as_ref().is_some_and(|c| !c.detached) && self.now.lock().state == PlayState::Playing
    }

    /// When the current song should be cut off, if it is playing.
    fn end_at(&self) -> Option<Instant> {
        if !self.playing() {
            return None;
        }
        let n = self.now.lock();
        let left = n.duration? - END_MARGIN - n.position();
        Some(Instant::now() + Duration::from_secs_f64(left.max(0.0)))
    }

    fn deadline(&self) -> Option<Instant> {
        [self.end_at(), self.next_poll, self.volume_due].into_iter().flatten().min()
    }

    fn poll_in(&mut self, d: Duration) {
        self.next_poll = Some(Instant::now() + d);
    }

    fn notice(&self, msg: impl Into<String>) {
        let _ = self.app.emit("player://notice", msg.into());
    }

    fn superseded(&self, epoch: u64) -> bool {
        self.epoch.load(Ordering::SeqCst) != epoch
    }

    async fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Load { epoch, song, autoplay } => {
                if self.superseded(epoch) {
                    return;
                }
                // A Spotify song that is only cued must not leave the previous one running.
                if !autoplay && self.sounding {
                    let _ = self.quiet().await;
                }
                self.cur = Some(Current { song, device: None, alias: None, detached: true, last_cmd: Instant::now(), paused_at: None });
                self.next_poll = None;
                if autoplay {
                    self.start(epoch, 0.0).await;
                }
            }
            Cmd::Play => {
                let Some(c) = &self.cur else { return };
                let epoch = self.epoch.load(Ordering::SeqCst);
                let pos = self.now.lock().position();
                if c.detached {
                    return self.start(epoch, pos).await;
                }
                let id = c.device.as_ref().map(|d| d.id.clone()).unwrap_or_default();
                match spotify::call(&self.app, "PUT", &format!("/me/player/play?device_id={id}"), None).await {
                    Ok(_) => self.commanded(PlayState::Playing, pos),
                    // Spotify was closed or moved on while paused: start the song again.
                    Err(_) => self.start(epoch, pos).await,
                }
            }
            Cmd::Pause => {
                if !self.playing() {
                    return;
                }
                let pos = self.now.lock().position();
                match self.quiet().await {
                    Ok(()) => self.commanded(PlayState::Paused, pos),
                    Err(e) => self.notice(e.explain()),
                }
            }
            Cmd::Seek(s) => {
                let Some(c) = &self.cur else { return };
                let (state, dur) = {
                    let n = self.now.lock();
                    (n.state, n.duration)
                };
                let to = s.clamp(0.0, dur.map_or(f64::MAX, |d| (d - 1.0).max(0.0)));
                if c.detached {
                    self.now.lock().set(state, to);
                    return;
                }
                match spotify::call(&self.app, "PUT", &format!("/me/player/seek?position_ms={}", (to * 1000.0) as u64), None).await {
                    Ok(_) => self.commanded(state, to),
                    Err(e) => self.notice(e.explain()),
                }
            }
            Cmd::Volume(v) => {
                self.volume = Some(v);
                if self.cur.as_ref().is_some_and(|c| !c.detached) {
                    // Dragging the slider sends many values: only the last one matters.
                    self.volume_due = Some(Instant::now() + Duration::from_millis(200));
                }
            }
            Cmd::Release(done) => {
                if self.sounding && self.quiet().await.is_err() {
                    self.notice("Couldn’t pause Spotify. You may need to pause it there.");
                }
                self.cur = None;
                self.next_poll = None;
                self.volume_due = None;
                if let Some(d) = done {
                    let _ = d.send(());
                }
            }
        }
    }

    /// Records a command that Spotify accepted and checks on it shortly.
    fn commanded(&mut self, state: PlayState, pos: f64) {
        self.now.lock().set(state, pos);
        self.sounding = state == PlayState::Playing;
        if let Some(c) = &mut self.cur {
            c.last_cmd = Instant::now();
            c.paused_at = (state == PlayState::Paused).then(Instant::now);
        }
        self.poll_in(Duration::from_millis(1200));
    }

    /// Pauses Spotify, trying twice.
    async fn quiet(&mut self) -> Result<(), ApiError> {
        let mut res = Ok(());
        for _ in 0..2 {
            res = match spotify::call(&self.app, "PUT", "/me/player/pause", None).await {
                Ok(_) => Ok(()),
                // Already paused, or no longer running: quiet either way.
                Err(e) if e.status == 404 || e.message.contains("Restriction violated") => Ok(()),
                Err(e) => Err(e),
            };
            if res.is_ok() {
                self.sounding = false;
                break;
            }
        }
        res
    }

    async fn devices(&self) -> Result<Option<Device>, ApiError> {
        let v = spotify::call(&self.app, "GET", "/me/player/devices", None).await?;
        Ok(pick_device(&parse_devices(&v), &hostname()))
    }

    /// Finds the Spotify app on this computer, opening it if needed.
    async fn find_device(&self, epoch: u64) -> Result<Option<Device>, ApiError> {
        if let Some(d) = self.devices().await? {
            return Ok(Some(d));
        }
        self.notice("Opening Spotify…");
        let _ = self.app.opener().open_url("spotify:", None::<&str>);
        let until = Instant::now() + WAKE_TIMEOUT;
        while Instant::now() < until && !self.superseded(epoch) {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            if let Some(d) = self.devices().await? {
                return Ok(Some(d));
            }
        }
        Ok(None)
    }

    async fn start(&mut self, epoch: u64, pos: f64) {
        match self.try_start(epoch, pos).await {
            Ok(()) => {}
            Err(_) if self.superseded(epoch) => {}
            Err(e) => {
                // The previous Spotify song may still be running.
                if self.sounding {
                    let _ = self.quiet().await;
                }
                self.now.lock().set(PlayState::Stopped, 0.0);
                self.next_poll = None;
                let title = self.cur.as_ref().map(|c| c.song.title.clone()).unwrap_or_default();
                if e.about_song() {
                    // Only this song is unavailable: say so and move on.
                    let _ = self.app.emit("player://error", format!("Spotify can’t play “{title}”."));
                } else {
                    self.notice(e.explain());
                }
            }
        }
    }

    async fn try_start(&mut self, epoch: u64, pos: f64) -> Result<(), ApiError> {
        let Some(uri) = self.cur.as_ref().map(|c| c.song.uri.clone()) else { return Ok(()) };
        let mut tries = 0;
        let device = loop {
            let Some(d) = self.find_device(epoch).await? else {
                return Err(ApiError::new(0, "Spotify isn’t open on this computer. Open the Spotify app, then press play again."));
            };
            if self.superseded(epoch) {
                return Ok(());
            }
            if d.active {
                self.send_volume(&d).await;
            }
            let body = json!({ "uris": [uri], "position_ms": (pos * 1000.0) as u64 });
            match spotify::call(&self.app, "PUT", &format!("/me/player/play?device_id={}", d.id), Some(body)).await {
                Ok(_) => break d,
                // The app has only just opened, or its device id changed.
                Err(e) if e.status == 404 && tries < 3 => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_millis(1000)).await;
                }
                Err(e) => return Err(e),
            }
        };
        if !device.active {
            self.send_volume(&device).await;
        }
        self.volume_due = None;
        if let Some(c) = &mut self.cur {
            c.detached = false;
            c.device = Some(device);
        }
        // Newer commands are waiting in the queue; Release or Load will deal with this song.
        self.commanded(PlayState::Playing, pos);
        Ok(())
    }

    async fn send_volume(&self, d: &Device) {
        if let (Some(v), true) = (self.volume, d.supports_volume) {
            let pct = (v.clamp(0.0, 1.0) * 100.0).round() as u32;
            let _ = spotify::call(&self.app, "PUT", &format!("/me/player/volume?volume_percent={pct}&device_id={}", d.id), None).await;
        }
    }

    async fn tick(&mut self) {
        let t = Instant::now();
        if self.end_at().is_some_and(|e| e <= t + Duration::from_millis(5)) {
            return self.finish().await;
        }
        if self.volume_due.is_some_and(|v| v <= t) {
            self.volume_due = None;
            if let Some(d) = self.cur.as_ref().and_then(|c| c.device.clone()) {
                self.send_volume(&d).await;
            }
        }
        if self.next_poll.is_some_and(|p| p <= t) {
            self.next_poll = None;
            self.poll().await;
        }
    }

    async fn finish(&mut self) {
        let quiet = self.quiet().await;
        self.now.lock().set(PlayState::Stopped, 0.0);
        if let Some(c) = &mut self.cur {
            c.detached = true;
        }
        self.next_poll = None;
        if quiet.is_err() {
            // Don't play a local song on top of Spotify.
            return self.notice("Lost contact with Spotify, so Llamp stopped here.");
        }
        let _ = self.app.emit("player://ended", ());
    }

    async fn poll(&mut self) {
        let asked = Instant::now();
        let res = spotify::call(&self.app, "GET", "/me/player", None).await;
        let v = match res {
            Ok(v) => v,
            Err(e) => {
                // Keep time without Spotify and ask again later.
                self.poll_in(e.retry_after.map_or(POLL, |s| Duration::from_secs(s.clamp(5, 300))));
                return;
            }
        };
        let snap = parse_snapshot(&v);
        let Some(c) = &mut self.cur else { return };
        if c.detached {
            return;
        }
        let (state, pos) = {
            let n = self.now.lock();
            (n.state, n.position())
        };
        let playing = state == PlayState::Playing;
        let e = Expect { song: &c.song, alias: c.alias.as_deref(), playing, pos, since_cmd: c.last_cmd.elapsed().as_secs_f64() };
        match judge(&e, snap.as_ref()) {
            Verdict::Wait => self.poll_in(Duration::from_millis(1000)),
            Verdict::Ended => self.finish().await,
            Verdict::Gone if !playing => c.detached = true,
            Verdict::Gone => {
                c.detached = true;
                self.sounding = false;
                self.now.lock().set(PlayState::Paused, pos);
                self.notice("Spotify stopped. Press play to carry on.");
            }
            Verdict::TakenOver => {
                c.detached = true;
                self.sounding = false;
                self.now.lock().set(PlayState::Paused, pos);
                if playing {
                    self.notice("Something else is playing in Spotify, so Llamp paused. Press play to come back to this song.");
                }
            }
            Verdict::Sync => {
                let Some(s) = snap else { return };
                let first = c.alias.is_none();
                c.alias = Some(s.uri.clone());
                self.sounding = s.playing;
                if s.playing {
                    c.paused_at = None;
                } else if c.paused_at.is_none() {
                    c.paused_at = Some(Instant::now());
                }
                let watch = s.playing || c.paused_at.is_some_and(|p| p.elapsed() < PAUSED_WATCH);
                {
                    let mut n = self.now.lock();
                    if s.duration.is_some() {
                        n.duration = s.duration;
                    }
                    let lag = if s.playing { asked.elapsed().as_secs_f64() / 2.0 } else { 0.0 };
                    let state = if s.playing { PlayState::Playing } else { PlayState::Paused };
                    n.set(state, s.progress + lag);
                }
                if let Some(d) = s.duration {
                    c.song.duration = Some(d);
                }
                if first {
                    let d = Details { uri: c.song.uri.clone(), image: s.image, device: c.device.as_ref().map(|d| d.name.clone()) };
                    let _ = self.app.emit("player://spotify", d);
                }
                if watch {
                    // One extra check just before the end keeps the cut-off accurate.
                    let left = self.end_at().map(|e| e.saturating_duration_since(Instant::now()));
                    let wait = match left {
                        Some(l) if l > Duration::from_secs(4) => POLL.min(l - Duration::from_secs(3)),
                        Some(_) => return,
                        None => POLL,
                    };
                    self.poll_in(wait);
                }
            }
        }
    }
}

/// Moves from Spotify to the local engine without the two overlapping.
pub async fn load_local(app: &AppHandle, path: std::path::PathBuf, autoplay: bool) {
    if app.state::<Remote>().release().await {
        app.state::<Engine>().load(path, autoplay);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song() -> Song {
        Song { uri: "spotify:track:A".into(), title: "Harbour Lights".into(), duration: Some(200.0) }
    }
    fn snap(uri: &str, playing: bool, progress: f64) -> Snapshot {
        Snapshot { uri: uri.into(), title: "x".into(), playing, progress, duration: Some(200.0), ..Default::default() }
    }
    fn check(playing: bool, pos: f64, since_cmd: f64, s: Option<Snapshot>) -> Verdict {
        let song = song();
        judge(&Expect { song: &song, alias: None, playing, pos, since_cmd }, s.as_ref())
    }

    #[test]
    fn follows_the_song() {
        assert_eq!(check(true, 50.0, 30.0, Some(snap("spotify:track:A", true, 51.0))), Verdict::Sync);
        assert_eq!(check(true, 50.0, 30.0, Some(snap("spotify:track:A", false, 50.0))), Verdict::Sync, "paused in Spotify");
    }

    #[test]
    fn ignores_stale_readings_after_a_command() {
        assert_eq!(check(true, 1.0, 1.0, Some(snap("spotify:track:OLD", true, 90.0))), Verdict::Wait);
        assert_eq!(check(true, 1.0, 1.0, None), Verdict::Wait);
        // Repeat one: the old reading is the same song, near its end.
        assert_eq!(check(true, 1.0, 1.0, Some(snap("spotify:track:A", true, 199.0))), Verdict::Wait);
        assert_eq!(check(false, 60.0, 1.0, Some(snap("spotify:track:A", true, 60.0))), Verdict::Wait);
    }

    #[test]
    fn notices_the_end() {
        assert_eq!(check(true, 199.0, 100.0, Some(snap("spotify:track:NEXT", true, 0.4))), Verdict::Ended, "autoplay moved on");
        assert_eq!(check(true, 199.0, 100.0, Some(snap("spotify:track:A", false, 0.0))), Verdict::Ended);
        assert_eq!(check(true, 197.0, 100.0, Some(snap("spotify:track:A", false, 197.0))), Verdict::Sync, "paused near the end");
    }

    #[test]
    fn lets_go_when_the_person_uses_spotify() {
        assert_eq!(check(true, 60.0, 30.0, Some(snap("spotify:track:B", true, 3.0))), Verdict::TakenOver);
        assert_eq!(check(false, 199.0, 30.0, Some(snap("spotify:track:B", true, 3.0))), Verdict::TakenOver);
        assert_eq!(check(true, 60.0, 30.0, None), Verdict::Gone);
    }

    #[test]
    fn accepts_the_same_recording_under_another_id() {
        let mut s = snap("spotify:track:RELINKED", true, 10.0);
        assert_eq!(check(true, 10.0, 30.0, Some(s.clone())), Verdict::TakenOver);
        s.linked = Some("spotify:track:A".into());
        assert_eq!(check(true, 10.0, 30.0, Some(s.clone())), Verdict::Sync);
        s.linked = None;
        s.title = "Harbour Lights".into();
        assert_eq!(check(true, 10.0, 30.0, Some(s)), Verdict::Sync);
    }

    #[test]
    fn prefers_this_computer() {
        let d = |name: &str, kind: &str, active| Device { id: name.into(), name: name.into(), kind: kind.into(), active, supports_volume: true };
        let list = [d("Phone", "Smartphone", true), d("office", "Computer", true), d("fruitbat", "Computer", false)];
        assert_eq!(pick_device(&list, "fruitbat").unwrap().name, "fruitbat");
        assert_eq!(pick_device(&list, "other").unwrap().name, "office");
        assert_eq!(pick_device(&list[..1], "fruitbat"), None, "never starts on a phone or speaker");
    }
}
