// Equalizer presets in dB for 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz.
export const BAND_LABELS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

export const BUILTIN_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  Rock: [5, 4, 2, -1, -2, -1, 2, 4, 5, 5],
  Pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  Dance: [6, 5, 2, 0, 0, -2, -3, -3, 0, 1],
  Club: [0, 0, 3, 4, 4, 4, 3, 1, 0, 0],
  Classical: [0, 0, 0, 0, 0, 0, -3, -3, -3, -5],
  Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  Electronic: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5],
  "Hip hop": [6, 5, 2, 3, -1, -1, 1, -1, 2, 3],
  Acoustic: [4, 4, 3, 1, 2, 1, 3, 3, 3, 2],
  Vocal: [-2, -3, -3, 1, 4, 4, 3, 1, 0, -2],
  Live: [-3, 0, 2, 3, 3, 3, 2, 2, 2, 2],
  Party: [5, 5, 0, 0, 0, 0, 0, 0, 5, 5],
  Reggae: [0, 0, 0, -3, 0, 4, 4, 0, 0, 0],
  Techno: [5, 4, 0, -3, -3, 0, 4, 5, 5, 4],
  Soft: [3, 1, 0, -1, 0, 2, 4, 5, 6, 7],
  "Bass boost": [8, 7, 5, 2, 0, 0, 0, 0, 0, 0],
  "Treble boost": [0, 0, 0, 0, 0, 1, 3, 5, 7, 8],
  "Bass & treble": [6, 5, 0, -4, -3, 1, 5, 7, 8, 8],
  Headphones: [3, 6, 3, -2, -1, 1, 3, 6, 8, 9],
  "Large hall": [6, 6, 3, 3, 0, -3, -3, -3, 0, 0],
};

export const QUICK_SHAPES: { key: string; title: string; gains: number[] }[] = [
  { key: "shapeBass", title: "Warm bass", gains: [6, 5, 3, 1, 0, 0, 0, 0, 0, 0] },
  { key: "shapeV", title: "Loudness (V shape)", gains: [6, 4, 1, -2, -3, -2, 0, 2, 4, 6] },
  { key: "shapeTreble", title: "Bright treble", gains: [0, 0, 0, 0, 0, 1, 2, 4, 6, 7] },
  { key: "shapeVocal", title: "Vocal presence", gains: [-3, -2, -1, 1, 3, 4, 3, 1, -1, -2] },
];
