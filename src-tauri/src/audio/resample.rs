//! Minimal streaming linear resampler for interleaved stereo frames.

pub struct Resampler {
    /// Input frames advanced per output frame (src_rate / dst_rate).
    step: f64,
    pos: f64,
    prev: [f32; 2],
}

impl Resampler {
    pub fn new(src_rate: u32, dst_rate: u32) -> Self {
        Self { step: src_rate as f64 / dst_rate as f64, pos: 0.0, prev: [0.0; 2] }
    }

    pub fn reset(&mut self) {
        self.pos = 0.0;
        self.prev = [0.0; 2];
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let n = input.len() / 2;
        if n == 0 {
            return;
        }
        if (self.step - 1.0).abs() < 1e-9 {
            out.extend_from_slice(&input[..n * 2]);
            return;
        }
        let get = |i: isize, ch: usize| -> f32 {
            if i < 0 { self.prev[ch] } else { input[i as usize * 2 + ch] }
        };
        // Frame index -1 refers to the last frame of the previous chunk.
        while self.pos < (n as f64 - 1.0) {
            let i0 = self.pos.floor();
            let frac = (self.pos - i0) as f32;
            let i0 = i0 as isize;
            for ch in 0..2 {
                let a = get(i0, ch);
                let b = get(i0 + 1, ch);
                out.push(a + (b - a) * frac);
            }
            self.pos += self.step;
        }
        self.pos -= n as f64;
        self.prev = [input[(n - 1) * 2], input[(n - 1) * 2 + 1]];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_length_tracks_ratio() {
        let mut r = Resampler::new(44100, 48000);
        let mut out = Vec::new();
        let chunk = vec![0.25f32; 2 * 1024];
        for _ in 0..100 {
            r.process(&chunk, &mut out);
        }
        let expected = 102400.0 * 48000.0 / 44100.0;
        let got = (out.len() / 2) as f64;
        assert!((got - expected).abs() < 4.0, "got {got} expected {expected}");
        assert!(out.iter().skip(4).all(|v| (*v - 0.25).abs() < 1e-6));
    }
}
