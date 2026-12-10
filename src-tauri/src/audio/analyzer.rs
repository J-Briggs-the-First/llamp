//! Turns the most recent output samples into log-spaced spectrum bands and a
//! short waveform for the visualizers.

use std::sync::Arc;

use rustfft::num_complex::Complex32;
use rustfft::{Fft, FftPlanner};

pub const FFT_SIZE: usize = 2048;
pub const BANDS: usize = 64;
pub const WAVE_POINTS: usize = 256;

pub struct Analyzer {
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    buf: Vec<Complex32>,
}

impl Analyzer {
    pub fn new() -> Self {
        let fft = FftPlanner::new().plan_fft_forward(FFT_SIZE);
        let window = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos())
            .collect();
        Self { fft, window, buf: vec![Complex32::default(); FFT_SIZE] }
    }

    /// Returns `BANDS` values in 0..=1 for frequencies from 30 Hz to 16 kHz.
    pub fn spectrum(&mut self, samples: &[f32], sample_rate: f32) -> Vec<f32> {
        let start = samples.len().saturating_sub(FFT_SIZE);
        let tail = &samples[start..];
        for (i, c) in self.buf.iter_mut().enumerate() {
            let s = tail.get(i).copied().unwrap_or(0.0);
            *c = Complex32::new(s * self.window[i], 0.0);
        }
        self.fft.process(&mut self.buf);
        let half = FFT_SIZE / 2;
        let bin_hz = sample_rate / FFT_SIZE as f32;
        let (lo, hi) = (30f32, 16000f32.min(sample_rate / 2.0));
        let ratio = (hi / lo).powf(1.0 / BANDS as f32);
        let norm = 2.0 / (FFT_SIZE as f32 * 0.5);
        (0..BANDS)
            .map(|b| {
                let f0 = lo * ratio.powi(b as i32);
                let f1 = f0 * ratio;
                let k0 = ((f0 / bin_hz) as usize).clamp(1, half - 1);
                let k1 = ((f1 / bin_hz).ceil() as usize).clamp(k0 + 1, half);
                let mag = self.buf[k0..k1].iter().map(|c| c.norm()).fold(0f32, f32::max) * norm;
                // +3 dB/octave tilt around 1 kHz so treble is as visible as bass.
                let fc = (f0 * f1).sqrt();
                let db = 20.0 * mag.max(1e-9).log10() + 3.0 * (fc / 1000.0).log2();
                ((db + 75.0) / 72.0).clamp(0.0, 1.0).powf(1.25)
            })
            .collect()
    }

    pub fn waveform(samples: &[f32]) -> Vec<f32> {
        let start = samples.len().saturating_sub(1024);
        let tail = &samples[start..];
        let step = (tail.len() / WAVE_POINTS).max(1);
        tail.iter().step_by(step).take(WAVE_POINTS).copied().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_peaks_in_expected_band() {
        let sr = 48000.0;
        let samples: Vec<f32> = (0..FFT_SIZE)
            .map(|i| (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / sr).sin() * 0.5)
            .collect();
        let mut a = Analyzer::new();
        let s = a.spectrum(&samples, sr);
        let (imax, _) = s.iter().enumerate().fold((0, 0f32), |m, (i, v)| if *v > m.1 { (i, *v) } else { m });
        let ratio = (16000f32 / 30.0).powf(1.0 / BANDS as f32);
        let f0 = 30.0 * ratio.powi(imax as i32);
        assert!(f0 > 800.0 && f0 < 1100.0, "peak band starts at {f0} Hz");
    }
}
