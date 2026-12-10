//! 10-band graphic equalizer built from RBJ peaking biquads, plus preamp.

use serde::{Deserialize, Serialize};

/// Classic 10-band centre frequencies (Hz).
pub const BANDS: [f32; 10] = [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];
const Q: f32 = 1.41;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EqParams {
    pub enabled: bool,
    /// Preamp in dB (-12..=12).
    pub preamp: f32,
    /// Per-band gain in dB (-12..=12).
    pub gains: [f32; 10],
}

impl Default for EqParams {
    fn default() -> Self {
        Self { enabled: true, preamp: 0.0, gains: [0.0; 10] }
    }
}

#[derive(Clone, Copy, Default)]
struct Coefs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

impl Coefs {
    fn peaking(freq: f32, gain_db: f32, sample_rate: f32) -> Self {
        // Bands above Nyquist are passed through.
        if gain_db.abs() < 0.01 || freq >= sample_rate * 0.49 {
            return Coefs { b0: 1.0, ..Default::default() };
        }
        let a = 10f32.powf(gain_db / 40.0);
        let w0 = 2.0 * std::f32::consts::PI * freq / sample_rate;
        let alpha = w0.sin() / (2.0 * Q);
        let cos = w0.cos();
        let a0 = 1.0 + alpha / a;
        Coefs {
            b0: (1.0 + alpha * a) / a0,
            b1: (-2.0 * cos) / a0,
            b2: (1.0 - alpha * a) / a0,
            a1: (-2.0 * cos) / a0,
            a2: (1.0 - alpha / a) / a0,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct State {
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

/// Stereo equalizer processing interleaved L/R frames in place.
pub struct Equalizer {
    sample_rate: f32,
    params: EqParams,
    coefs: [Coefs; 10],
    state: [[State; 10]; 2],
    preamp_lin: f32,
}

impl Equalizer {
    pub fn new(sample_rate: f32) -> Self {
        let mut eq = Self {
            sample_rate,
            params: EqParams::default(),
            coefs: [Coefs::default(); 10],
            state: [[State::default(); 10]; 2],
            preamp_lin: 1.0,
        };
        eq.set_params(EqParams::default());
        eq
    }

    pub fn set_params(&mut self, p: EqParams) {
        for (i, c) in self.coefs.iter_mut().enumerate() {
            *c = Coefs::peaking(BANDS[i], p.gains[i].clamp(-12.0, 12.0), self.sample_rate);
        }
        self.preamp_lin = 10f32.powf(p.preamp.clamp(-12.0, 12.0) / 20.0);
        self.params = p;
    }

    pub fn process(&mut self, frames: &mut [f32]) {
        if !self.params.enabled {
            return;
        }
        for frame in frames.chunks_exact_mut(2) {
            for ch in 0..2 {
                let mut x = frame[ch] * self.preamp_lin;
                for (c, s) in self.coefs.iter().zip(self.state[ch].iter_mut()) {
                    if c.b0 == 1.0 && c.a1 == 0.0 {
                        continue;
                    }
                    let y = c.b0 * x + c.b1 * s.x1 + c.b2 * s.x2 - c.a1 * s.y1 - c.a2 * s.y2;
                    s.x2 = s.x1;
                    s.x1 = x;
                    s.y2 = s.y1;
                    s.y1 = y;
                    x = y;
                }
                frame[ch] = x;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_eq_is_identity() {
        let mut eq = Equalizer::new(48000.0);
        let mut buf: Vec<f32> = (0..512).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        let orig = buf.clone();
        eq.process(&mut buf);
        for (a, b) in buf.iter().zip(orig.iter()) {
            assert!((a - b).abs() < 1e-6);
        }
    }

    #[test]
    fn boost_raises_level_at_band() {
        let sr = 48000.0;
        let mut eq = Equalizer::new(sr);
        let mut p = EqParams::default();
        p.gains[5] = 12.0; // 1 kHz
        eq.set_params(p);
        let n = 48000;
        let mut buf: Vec<f32> = (0..n)
            .flat_map(|i| {
                let v = (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / sr).sin() * 0.1;
                [v, v]
            })
            .collect();
        eq.process(&mut buf);
        let peak = buf[n..].iter().fold(0f32, |m, v| m.max(v.abs()));
        // +12 dB is ~3.98x.
        assert!(peak > 0.35 && peak < 0.42, "peak {peak}");
    }
}
