//! End-to-end: decode a generated WAV through the engine (silent clock when
//! there is no sound card) and check position, seek and end-of-track.

use std::sync::mpsc;
use std::time::{Duration, Instant};

fn write_wav(path: &std::path::Path, secs: f32, rate: u32) {
    let n = (secs * rate as f32) as u32;
    let mut data = Vec::with_capacity(44 + n as usize * 4);
    let byte_len = n * 4;
    data.extend_from_slice(b"RIFF");
    data.extend_from_slice(&(36 + byte_len).to_le_bytes());
    data.extend_from_slice(b"WAVEfmt ");
    data.extend_from_slice(&16u32.to_le_bytes());
    data.extend_from_slice(&1u16.to_le_bytes());
    data.extend_from_slice(&2u16.to_le_bytes());
    data.extend_from_slice(&rate.to_le_bytes());
    data.extend_from_slice(&(rate * 4).to_le_bytes());
    data.extend_from_slice(&4u16.to_le_bytes());
    data.extend_from_slice(&16u16.to_le_bytes());
    data.extend_from_slice(b"data");
    data.extend_from_slice(&byte_len.to_le_bytes());
    for i in 0..n {
        let v = ((2.0 * std::f32::consts::PI * 440.0 * i as f32 / rate as f32).sin() * 12000.0) as i16;
        data.extend_from_slice(&v.to_le_bytes());
        data.extend_from_slice(&v.to_le_bytes());
    }
    std::fs::write(path, data).unwrap();
}

#[test]
fn plays_seeks_and_ends() {
    let dir = std::env::temp_dir().join("llamp-test");
    std::fs::create_dir_all(&dir).unwrap();
    let wav = dir.join("tone.wav");
    write_wav(&wav, 1.5, 44100);

    let (tx, rx) = mpsc::channel();
    let engine = llamp_lib::test_support::Engine::new(move |ev| {
        if let llamp_lib::test_support::Event::Ended = ev {
            let _ = tx.send(());
        }
    });
    engine.load(wav.clone(), true);
    std::thread::sleep(Duration::from_millis(400));
    let st = engine.status();
    assert!((st.duration.unwrap() - 1.5).abs() < 0.01, "duration {:?}", st.duration);
    assert!(st.position > 0.1, "position {}", st.position);

    engine.seek(1.0);
    std::thread::sleep(Duration::from_millis(100));
    assert!(engine.status().position >= 0.99);

    let start = Instant::now();
    rx.recv_timeout(Duration::from_secs(3)).expect("track should end");
    assert!(start.elapsed() < Duration::from_secs(2));
}
