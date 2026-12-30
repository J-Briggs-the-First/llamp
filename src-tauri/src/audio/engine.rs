//! Playback engine: a decoder thread feeds a shared buffer that the audio
//! output callback drains, applying the EQ and volume in real time.

use std::collections::VecDeque;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use crossbeam_channel::{unbounded, Receiver, RecvTimeoutError, Sender};
use parking_lot::Mutex;
use serde::Serialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

use super::eq::{EqParams, Equalizer};
use super::resample::Resampler;

/// Mono samples kept for the visualizer.
pub const SCOPE_LEN: usize = 4096;
/// Seconds of decoded audio buffered ahead of the output.
const BUFFER_SECS: f32 = 0.25;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlayState {
    Stopped,
    Playing,
    Paused,
}

#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub state: PlayState,
    pub position: f64,
    pub duration: Option<f64>,
    pub path: Option<String>,
    /// Channels in the source file (1 = mono), when known.
    pub channels: Option<usize>,
}

pub enum Event {
    Ended,
    Error(String),
}

/// State shared between the decoder thread, the output callback and callers.
pub struct Shared {
    buf: Mutex<VecDeque<f32>>,
    eq: Mutex<EqParams>,
    eq_ver: AtomicU64,
    volume: AtomicU32,
    /// -1 (left) ..= 1 (right).
    balance: AtomicU32,
    paused: AtomicBool,
    played_frames: AtomicU64,
    pub device_rate: AtomicU32,
    pub scope: Mutex<VecDeque<f32>>,
    eof: AtomicBool,
    info: Mutex<Info>,
}

struct Info {
    state: PlayState,
    base_offset: f64,
    duration: Option<f64>,
    path: Option<String>,
    channels: Option<usize>,
}

enum Cmd {
    Load(PathBuf, bool),
    Play,
    Pause,
    Stop,
    Seek(f64),
}

pub struct Engine {
    shared: Arc<Shared>,
    tx: Sender<Cmd>,
}

impl Engine {
    /// Starts the output and decoder threads. `on_event` is called from the
    /// decoder thread when a track ends or fails.
    pub fn new(on_event: impl Fn(Event) + Send + 'static) -> Self {
        let shared = Arc::new(Shared {
            buf: Mutex::new(VecDeque::with_capacity(48000)),
            eq: Mutex::new(EqParams::default()),
            eq_ver: AtomicU64::new(1),
            volume: AtomicU32::new(0.8f32.to_bits()),
            balance: AtomicU32::new(0f32.to_bits()),
            paused: AtomicBool::new(true),
            played_frames: AtomicU64::new(0),
            device_rate: AtomicU32::new(48000),
            scope: Mutex::new(VecDeque::from(vec![0.0; SCOPE_LEN])),
            eof: AtomicBool::new(false),
            info: Mutex::new(Info { state: PlayState::Stopped, base_offset: 0.0, duration: None, path: None, channels: None }),
        });

        let (rate_tx, rate_rx) = crossbeam_channel::bounded(1);
        let s = shared.clone();
        thread::Builder::new()
            .name("llamp-output".into())
            .spawn(move || run_output(s, rate_tx))
            .expect("spawn output thread");
        let rate = rate_rx.recv_timeout(Duration::from_secs(5)).unwrap_or(48000);
        shared.device_rate.store(rate, Ordering::Relaxed);

        let (tx, rx) = unbounded();
        let s = shared.clone();
        thread::Builder::new()
            .name("llamp-decoder".into())
            .spawn(move || run_decoder(s, rx, on_event))
            .expect("spawn decoder thread");

        Self { shared, tx }
    }

    pub fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    pub fn load(&self, path: PathBuf, autoplay: bool) {
        let _ = self.tx.send(Cmd::Load(path, autoplay));
    }
    pub fn play(&self) {
        let _ = self.tx.send(Cmd::Play);
    }
    pub fn pause(&self) {
        let _ = self.tx.send(Cmd::Pause);
    }
    pub fn stop(&self) {
        let _ = self.tx.send(Cmd::Stop);
    }
    pub fn seek(&self, secs: f64) {
        let _ = self.tx.send(Cmd::Seek(secs.max(0.0)));
    }
    pub fn set_volume(&self, v: f32) {
        self.shared.volume.store(v.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }
    /// Stereo balance: -1 is left only, 0 centre, 1 right only.
    pub fn set_balance(&self, b: f32) {
        let b = if b.is_finite() { b.clamp(-1.0, 1.0) } else { 0.0 };
        self.shared.balance.store(b.to_bits(), Ordering::Relaxed);
    }
    pub fn set_eq(&self, p: EqParams) {
        *self.shared.eq.lock() = p;
        self.shared.eq_ver.fetch_add(1, Ordering::Release);
    }

    pub fn status(&self) -> Status {
        self.shared.status()
    }
}

impl Shared {
    pub fn status(&self) -> Status {
        let info = self.info.lock();
        let rate = self.device_rate.load(Ordering::Relaxed).max(1) as f64;
        let mut position = info.base_offset + self.played_frames.load(Ordering::Relaxed) as f64 / rate;
        if let Some(d) = info.duration {
            position = position.min(d);
        }
        Status { state: info.state, position, duration: info.duration, path: info.path.clone(), channels: info.channels }
    }

    pub fn is_playing(&self) -> bool {
        self.info.lock().state == PlayState::Playing
    }

    /// Moves to an output with another sample rate, keeping the position. What was
    /// already decoded for the old rate (under a quarter second) is skipped.
    fn change_rate(&self, rate: u32) {
        let old = self.device_rate.load(Ordering::Relaxed);
        if old == rate {
            return;
        }
        let buffered = {
            let mut buf = self.buf.lock();
            let n = buf.len() / 2;
            buf.clear();
            n
        };
        let mut info = self.info.lock();
        let played = self.played_frames.swap(0, Ordering::Relaxed) + buffered as u64;
        info.base_offset += played as f64 / old.max(1) as f64;
        self.device_rate.store(rate, Ordering::Relaxed);
    }

    fn clear_buffer(&self) {
        self.buf.lock().clear();
        self.played_frames.store(0, Ordering::Relaxed);
    }
}

// ---------------------------------------------------------------------------
// Output side
// ---------------------------------------------------------------------------

/// Turning the balance to one side fades the other; the near side keeps its level.
fn balance_gains(b: f32) -> (f32, f32) {
    (1.0 - b.max(0.0), 1.0 + b.min(0.0))
}

/// Fills `out` (interleaved stereo) from the shared buffer, applying EQ and volume.
fn render(shared: &Shared, eq: &mut Equalizer, eq_ver: &mut u64, out: &mut [f32]) {
    let ver = shared.eq_ver.load(Ordering::Acquire);
    if ver != *eq_ver {
        if let Some(p) = shared.eq.try_lock() {
            eq.set_params(p.clone());
            *eq_ver = ver;
        }
    }
    if shared.paused.load(Ordering::Relaxed) {
        out.fill(0.0);
        return;
    }
    let filled;
    {
        let mut buf = shared.buf.lock();
        let n = out.len().min(buf.len() & !1);
        for (o, s) in out.iter_mut().zip(buf.drain(..n)) {
            *o = s;
        }
        filled = n;
    }
    out[filled..].fill(0.0);
    shared.played_frames.fetch_add((filled / 2) as u64, Ordering::Relaxed);
    if filled == 0 {
        return;
    }
    eq.process(&mut out[..filled]);
    let vol = f32::from_bits(shared.volume.load(Ordering::Relaxed));
    let gain = vol * vol; // perceptual taper
    let (left, right) = balance_gains(f32::from_bits(shared.balance.load(Ordering::Relaxed)));
    for f in out[..filled].chunks_exact_mut(2) {
        f[0] = (f[0] * gain * left).clamp(-1.0, 1.0);
        f[1] = (f[1] * gain * right).clamp(-1.0, 1.0);
    }
    if let Some(mut scope) = shared.scope.try_lock() {
        for f in out[..filled].chunks_exact(2) {
            scope.push_back((f[0] + f[1]) * 0.5);
        }
        let excess = scope.len().saturating_sub(SCOPE_LEN);
        scope.drain(..excess);
    }
}

fn run_output(shared: Arc<Shared>, rate_tx: Sender<u32>) {
    let mut first = true;
    loop {
        // The stream reports here when its device goes away.
        let (lost_tx, lost_rx) = crossbeam_channel::bounded(1);
        let opened = open_device(shared.clone(), lost_tx);
        if let Ok((_, rate, _)) = &opened {
            if first {
                let _ = rate_tx.send(*rate);
            } else {
                shared.change_rate(*rate);
            }
        } else if first {
            let _ = rate_tx.send(48000);
        }
        match opened {
            // Linux sound servers move the stream themselves: keep it for the life of the process.
            Ok(_stream) if !FOLLOW_DEVICE => loop {
                thread::park();
            },
            Ok((_stream, _, name)) => {
                // Until the device is unplugged or another one becomes the default.
                while let Err(RecvTimeoutError::Timeout) = lost_rx.recv_timeout(Duration::from_secs(1)) {
                    if default_device_name().is_some_and(|n| n != name) {
                        break;
                    }
                }
            }
            Err(e) => {
                if first {
                    eprintln!("[llamp] no audio output ({e}); using a silent clock so playback still advances");
                }
                let rate = shared.device_rate.load(Ordering::Relaxed).max(1);
                let mut eq = Equalizer::new(rate as f32);
                let mut ver = 0;
                let mut block = vec![0f32; 1024 * 2];
                let period = Duration::from_secs_f64(1024.0 / rate as f64);
                let since = Instant::now();
                // Look for a sound card again every couple of seconds.
                while !FOLLOW_DEVICE || since.elapsed() < Duration::from_secs(2) {
                    render(&shared, &mut eq, &mut ver, &mut block);
                    thread::sleep(period);
                }
            }
        }
        first = false;
    }
}

/// WASAPI streams stay on the device they were opened on, so on Windows Llamp
/// itself moves to the new default when headphones are plugged in or removed.
const FOLLOW_DEVICE: bool = cfg!(windows);

fn default_device_name() -> Option<String> {
    cpal::default_host().default_output_device()?.name().ok()
}

/// Opens the default output: the stream, its sample rate and the device name.
fn open_device(shared: Arc<Shared>, lost: Sender<()>) -> anyhow::Result<(cpal::Stream, u32, String)> {
    let host = cpal::default_host();
    let device = host.default_output_device().ok_or_else(|| anyhow::anyhow!("no default output device"))?;
    let supported = device.default_output_config()?;
    let rate = supported.sample_rate().0;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let stream = match format {
        cpal::SampleFormat::F32 => build_stream::<f32>(&device, &config, shared, lost)?,
        cpal::SampleFormat::I16 => build_stream::<i16>(&device, &config, shared, lost)?,
        cpal::SampleFormat::U16 => build_stream::<u16>(&device, &config, shared, lost)?,
        cpal::SampleFormat::I32 => build_stream::<i32>(&device, &config, shared, lost)?,
        other => anyhow::bail!("unsupported sample format {other:?}"),
    };
    stream.play()?;
    Ok((stream, rate, device.name().unwrap_or_default()))
}

fn build_stream<T>(device: &cpal::Device, config: &cpal::StreamConfig, shared: Arc<Shared>, lost: Sender<()>) -> anyhow::Result<cpal::Stream>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = config.channels as usize;
    let mut eq = Equalizer::new(config.sample_rate.0 as f32);
    let mut ver = 0u64;
    let mut stereo: Vec<f32> = Vec::with_capacity(8192);
    let stream = device.build_output_stream(
        config,
        move |data: &mut [T], _| {
            let frames = data.len() / channels.max(1);
            stereo.resize(frames * 2, 0.0);
            render(&shared, &mut eq, &mut ver, &mut stereo);
            for (i, frame) in data.chunks_mut(channels).enumerate() {
                let (l, r) = (stereo[i * 2], stereo[i * 2 + 1]);
                match channels {
                    1 => frame[0] = T::from_sample((l + r) * 0.5),
                    _ => {
                        frame[0] = T::from_sample(l);
                        frame[1] = T::from_sample(r);
                        for s in frame.iter_mut().skip(2) {
                            *s = T::from_sample(0.0);
                        }
                    }
                }
            }
        },
        move |err| {
            eprintln!("[llamp] output stream error: {err}");
            let _ = lost.try_send(());
        },
        None,
    )?;
    Ok(stream)
}

// ---------------------------------------------------------------------------
// Decoder side
// ---------------------------------------------------------------------------

struct Track {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    /// With the output rate it was made for.
    resampler: Option<(u32, Resampler)>,
    scratch: Vec<f32>,
    out: Vec<f32>,
}

fn open_track(path: &Path) -> anyhow::Result<(Track, Option<f64>, Option<usize>)> {
    let file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let fmt_opts = FormatOptions { enable_gapless: true, ..Default::default() };
    let probed = symphonia::default::get_probe().format(&hint, mss, &fmt_opts, &MetadataOptions::default())?;
    let format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| anyhow::anyhow!("no playable audio track"))?;
    let params = track.codec_params.clone();
    let track_id = track.id;
    let duration = match (params.n_frames, params.time_base, params.sample_rate) {
        (Some(n), Some(tb), _) => {
            let t = tb.calc_time(n);
            Some(t.seconds as f64 + t.frac)
        }
        (Some(n), None, Some(sr)) => Some(n as f64 / sr as f64),
        _ => None,
    };
    let decoder = symphonia::default::get_codecs().make(&params, &DecoderOptions::default())?;
    Ok((
        Track { format, decoder, track_id, resampler: None, scratch: Vec::new(), out: Vec::new() },
        duration,
        params.channels.map(|c| c.count()),
    ))
}

enum Step {
    Data,
    Eof,
}

impl Track {
    /// Decodes one packet into `self.out` (stereo, device rate).
    fn step(&mut self, device_rate: u32) -> anyhow::Result<Step> {
        self.out.clear();
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(Step::Eof),
                Err(SymError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            if packet.track_id() != self.track_id {
                continue;
            }
            let decoded = match self.decoder.decode(&packet) {
                Ok(d) => d,
                Err(SymError::DecodeError(e)) => {
                    eprintln!("[llamp] skipping bad packet: {e}");
                    continue;
                }
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(Step::Eof),
                Err(e) => return Err(e.into()),
            };
            let spec = *decoded.spec();
            let channels = spec.channels.count().max(1);
            let mut sb = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
            sb.copy_interleaved_ref(decoded);
            self.scratch.clear();
            for frame in sb.samples().chunks_exact(channels) {
                let (l, r) = if channels == 1 { (frame[0], frame[0]) } else { (frame[0], frame[1]) };
                self.scratch.push(l);
                self.scratch.push(r);
            }
            if self.resampler.as_ref().is_some_and(|(r, _)| *r != device_rate) {
                self.resampler = None;
            }
            let (_, rs) = self.resampler.get_or_insert_with(|| (device_rate, Resampler::new(spec.rate, device_rate)));
            rs.process(&self.scratch, &mut self.out);
            return Ok(Step::Data);
        }
    }

    fn seek(&mut self, secs: f64) -> anyhow::Result<f64> {
        let seeked = self.format.seek(
            SeekMode::Accurate,
            SeekTo::Time { time: Time::from(secs), track_id: Some(self.track_id) },
        )?;
        self.decoder.reset();
        if let Some((_, r)) = self.resampler.as_mut() {
            r.reset();
        }
        let tb = self.format.tracks().iter().find(|t| t.id == self.track_id).and_then(|t| t.codec_params.time_base);
        Ok(match tb {
            Some(tb) => {
                let t = tb.calc_time(seeked.actual_ts);
                t.seconds as f64 + t.frac
            }
            None => secs,
        })
    }
}

fn run_decoder(shared: Arc<Shared>, rx: Receiver<Cmd>, on_event: impl Fn(Event)) {
    let mut track: Option<Track> = None;
    let mut ended_sent = true;
    loop {
        let rate = shared.device_rate.load(Ordering::Relaxed);
        let target = (rate as f32 * 2.0 * BUFFER_SECS) as usize;
        let need_data = track.is_some()
            && !shared.eof.load(Ordering::Relaxed)
            && shared.buf.lock().len() < target;

        let cmd = if need_data {
            rx.try_recv().ok()
        } else {
            match rx.recv_timeout(Duration::from_millis(10)) {
                Ok(c) => Some(c),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        };

        if let Some(cmd) = cmd {
            match cmd {
                Cmd::Load(path, autoplay) => {
                    shared.paused.store(true, Ordering::Relaxed);
                    shared.clear_buffer();
                    shared.eof.store(false, Ordering::Relaxed);
                    match open_track(&path) {
                        Ok((t, duration, channels)) => {
                            track = Some(t);
                            ended_sent = false;
                            let mut info = shared.info.lock();
                            info.base_offset = 0.0;
                            info.duration = duration;
                            info.channels = channels;
                            info.path = Some(path.to_string_lossy().into_owned());
                            info.state = if autoplay { PlayState::Playing } else { PlayState::Paused };
                            shared.paused.store(!autoplay, Ordering::Relaxed);
                        }
                        Err(e) => {
                            track = None;
                            let mut info = shared.info.lock();
                            info.state = PlayState::Stopped;
                            info.path = Some(path.to_string_lossy().into_owned());
                            info.duration = None;
                            info.channels = None;
                            drop(info);
                            on_event(Event::Error(format!("Could not open {}: {e}", path.display())));
                        }
                    }
                }
                Cmd::Play => {
                    if track.is_some() {
                        shared.info.lock().state = PlayState::Playing;
                        shared.paused.store(false, Ordering::Relaxed);
                    }
                }
                Cmd::Pause => {
                    let mut info = shared.info.lock();
                    if info.state == PlayState::Playing {
                        info.state = PlayState::Paused;
                        shared.paused.store(true, Ordering::Relaxed);
                    }
                }
                Cmd::Stop => {
                    shared.paused.store(true, Ordering::Relaxed);
                    shared.info.lock().state = PlayState::Stopped;
                    // Rewind so Play restarts the track, like the classic player.
                    if let Some(t) = track.as_mut() {
                        let _ = t.seek(0.0);
                    }
                    shared.clear_buffer();
                    shared.eof.store(false, Ordering::Relaxed);
                    shared.info.lock().base_offset = 0.0;
                }
                Cmd::Seek(secs) => {
                    if let Some(t) = track.as_mut() {
                        match t.seek(secs) {
                            Ok(actual) => {
                                shared.clear_buffer();
                                shared.eof.store(false, Ordering::Relaxed);
                                shared.info.lock().base_offset = actual;
                                ended_sent = false;
                            }
                            Err(e) => on_event(Event::Error(format!("Seek failed: {e}"))),
                        }
                    }
                }
            }
            continue;
        }

        if need_data {
            if let Some(t) = track.as_mut() {
                match t.step(rate) {
                    Ok(Step::Data) => shared.buf.lock().extend(t.out.iter().copied()),
                    Ok(Step::Eof) => shared.eof.store(true, Ordering::Relaxed),
                    Err(e) => {
                        shared.eof.store(true, Ordering::Relaxed);
                        on_event(Event::Error(format!("Decode error: {e}")));
                    }
                }
            }
        }

        // End of track: decoder finished and the output drained the buffer.
        if !ended_sent
            && shared.eof.load(Ordering::Relaxed)
            && shared.buf.lock().is_empty()
            && shared.is_playing()
        {
            ended_sent = true;
            shared.paused.store(true, Ordering::Relaxed);
            shared.info.lock().state = PlayState::Stopped;
            on_event(Event::Ended);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_output_keeps_position() {
        // Hand-made state: no threads, so nothing else moves the clock.
        let shared = Shared {
            buf: Mutex::new(VecDeque::from(vec![0.0; 44100])), // half a second
            eq: Mutex::new(EqParams::default()),
            eq_ver: AtomicU64::new(1),
            volume: AtomicU32::new(0),
            balance: AtomicU32::new(0),
            paused: AtomicBool::new(false),
            played_frames: AtomicU64::new(44100 * 10),
            device_rate: AtomicU32::new(44100),
            scope: Mutex::new(VecDeque::new()),
            eof: AtomicBool::new(false),
            info: Mutex::new(Info { state: PlayState::Playing, base_offset: 5.0, duration: None, path: None, channels: None }),
        };
        shared.change_rate(96000);
        assert!((shared.status().position - 15.5).abs() < 1e-6);
        shared.played_frames.store(96000, Ordering::Relaxed);
        assert!((shared.status().position - 16.5).abs() < 1e-6);
    }

    #[test]
    fn balance_fades_only_the_far_side() {
        assert_eq!(balance_gains(0.0), (1.0, 1.0));
        assert_eq!(balance_gains(-1.0), (1.0, 0.0));
        assert_eq!(balance_gains(1.0), (0.0, 1.0));
        assert_eq!(balance_gains(0.25), (0.75, 1.0));
    }
}
