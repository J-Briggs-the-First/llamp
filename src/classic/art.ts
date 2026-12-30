// Artwork for the Throwback skin. Everything is original and drawn in code at
// the classic 1x pixel size, then scaled up with hard pixel edges. The layout
// (275x116 windows, control positions and sizes) follows the classic layout.

import { text, centred, bigDigit, textWidth } from "./font";

export const W = 275;
export const H = 116;
export const SHADE_H = 14;

type Ctx = CanvasRenderingContext2D;

export const C = {
  lit: "#00e81c",
  dim: "#0a2410",
  lcd: "#000000",
  bodyHi: "#6d7190",
  body: "#3b3d57",
  bodyLo: "#1c1d2c",
  face: "#b9c4d0",
  faceHi: "#f2f6fa",
  faceLo: "#6a7486",
  ink: "#23263a",
  gold: "#e3c77c",
  goldLo: "#7d6533",
  label: "#c9cede",
};

const R = (c: Ctx, x: number, y: number, w: number, h: number, f: string) => ((c.fillStyle = f), c.fillRect(x, y, w, h));

/** 1px light edge top-left, dark edge bottom-right (or sunken when swapped). */
function bevel(c: Ctx, x: number, y: number, w: number, h: number, hi: string, lo: string) {
  R(c, x, y, w, 1, hi);
  R(c, x, y, 1, h, hi);
  R(c, x, y + h - 1, w, 1, lo);
  R(c, x + w - 1, y, 1, h, lo);
}
const sunken = (c: Ctx, x: number, y: number, w: number, h: number, fill = C.lcd) => {
  bevel(c, x - 1, y - 1, w + 2, h + 2, C.bodyLo, C.bodyHi);
  R(c, x, y, w, h, fill);
};

/** Brushed dark metal: a vertical gradient with fine repeatable grain. */
function metal(c: Ctx, x: number, y: number, w: number, h: number, top = [82, 85, 116], bottom = [43, 44, 66]) {
  for (let j = 0; j < h; j++) {
    const t = j / Math.max(1, h - 1);
    for (let i = 0; i < w; i++) {
      const n = (((i * 73 + (y + j) * 151 + ((i * (y + j)) % 7) * 31) % 11) - 5) * 0.55;
      const sheen = 7 * Math.sin((i / w) * Math.PI * 2 + 0.7);
      const v = (k: number) => Math.round(top[k] + (bottom[k] - top[k]) * t + n + sheen);
      c.fillStyle = `rgb(${v(0)},${v(1)},${v(2)})`;
      c.fillRect(x + i, y + j, 1, 1);
    }
  }
}

/** A raised silver button face. */
export function face(c: Ctx, x: number, y: number, w: number, h: number, down = false) {
  const g = c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, down ? "#8792a3" : "#d3dbe4");
  g.addColorStop(1, down ? "#a3aebd" : "#9aa6b6");
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
  if (down) bevel(c, x, y, w, h, "#4d5566", "#c3ccd8");
  else {
    bevel(c, x, y, w, h, C.faceHi, C.faceLo);
    R(c, x + 1, y + h - 2, w - 2, 1, "#828da0");
    R(c, x + w - 2, y + 1, 1, h - 2, "#828da0");
  }
}

/** Title bar: a dark strip with a pair of gold rules either side of the name. */
export function titlebar(c: Ctx, name: string, active: boolean, h = SHADE_H, from = 18, to = 241) {
  metal(c, 0, 0, W, h, [58, 60, 86], [30, 31, 48]);
  bevel(c, 0, 0, W, h, C.bodyHi, "#0c0d16");
  const w = textWidth(name) + 8;
  const mid = Math.floor(W / 2);
  const y = Math.floor(h / 2) - 3;
  const hi = active ? C.gold : "#7c7f96";
  const lo = active ? C.goldLo : "#3f4157";
  for (const yy of [y, y + 4]) {
    for (const [a, b] of [[from, mid - w / 2], [mid + w / 2, to]]) {
      R(c, Math.round(a), yy, Math.round(b - a), 1, hi);
      R(c, Math.round(a), yy + 1, Math.round(b - a), 1, lo);
    }
  }
  centred(c, name, mid, y + 0, active ? "#fdfbf2" : "#9a9db2");
}

export type TitleBtn = "menu" | "min" | "shade" | "unshade" | "close";
export function titleButton(c: Ctx, kind: TitleBtn, x: number, y: number, down: boolean) {
  R(c, x, y, 9, 9, down ? "#1a1b29" : "#4b4e6c");
  bevel(c, x, y, 9, 9, down ? "#0c0d16" : "#9599b4", down ? "#6d7190" : "#14151f");
  const k = down ? "#fff2c4" : C.gold;
  if (kind === "menu") {
    // little bolt
    [[5, 1], [4, 2], [3, 3], [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [5, 5], [4, 6], [3, 7]].forEach(([i, j]) => R(c, x + i, y + j, 1, 1, k));
  } else if (kind === "min") R(c, x + 2, y + 6, 5, 1, k);
  else if (kind === "shade") (R(c, x + 2, y + 2, 5, 1, k), R(c, x + 2, y + 3, 5, 1, k));
  else if (kind === "unshade") (bevel(c, x + 2, y + 2, 5, 5, k, k), R(c, x + 2, y + 3, 5, 1, k));
  else for (let i = 0; i < 5; i++) (R(c, x + 2 + i, y + 2 + i, 1, 1, k), R(c, x + 6 - i, y + 2 + i, 1, 1, k));
}

/** The gold bolt from Llamp's own logo. */
function bolt(c: Ctx, x: number, y: number) {
  const rows = ["......##", ".....##.", "....##..", "...###..", "..###...", ".#######", ".######.", "...###..", "..###...", "..##....", ".##.....", ".#......"];
  rows.forEach((r, j) => [...r].forEach((p, i) => {
    if (p !== "#") return;
    R(c, x + i + 1, y + j + 1, 1, 1, "#14151f");
    R(c, x + i, y + j, 1, 1, ["#fff0b8", "#ffe08a", "#f7c84a", "#f2a81d", "#d9890f"][Math.min(4, Math.floor(j / 2.4))]);
  }));
}

// ---------------------------------------------------------------------------
// Main window
// ---------------------------------------------------------------------------

export function mainBody(c: Ctx) {
  metal(c, 0, 0, W, H);
  bevel(c, 0, 0, W, H, C.bodyHi, "#0c0d16");
  bevel(c, 1, 1, W - 2, H - 2, "#55587a", "#25263a");
  // Clock and visualizer panel, with the option strip down its left edge.
  sunken(c, 10, 22, 92, 42);
  // Song title, bitrate and sample rate.
  sunken(c, 109, 24, 157, 12);
  sunken(c, 109, 41, 18, 10);
  sunken(c, 154, 41, 13, 10);
  text(c, "KBPS", 130, 44, C.label);
  text(c, "KHZ", 170, 44, C.label);
  bolt(c, 254, 92);
}

/** Letters down the left of the display: options, on top, info, double size, visualizer. */
export const CLUTTER = ["O", "A", "I", "D", "V"] as const;
export function clutterbar(c: Ctx, on: Partial<Record<string, boolean>>, hover: string | null) {
  R(c, 10, 22, 9, 42, "#2a2c40");
  bevel(c, 10, 22, 9, 42, "#5b5e7e", "#12131e");
  CLUTTER.forEach((l, i) => text(c, l, 13, 25 + i * 8, on[l] ? C.gold : hover === l ? "#ffffff" : "#9a9fbc"));
}

export function playIndicator(c: Ctx, state: "stopped" | "playing" | "paused") {
  R(c, 24, 28, 12, 9, C.lcd);
  if (state === "playing") {
    for (let i = 0; i < 5; i++) R(c, 28 + i, 28 + i, 1, 9 - i * 2, C.lit);
    R(c, 24, 28, 2, 9, "#0b8f1b");
  } else if (state === "paused") (R(c, 27, 28, 2, 9, C.lit), R(c, 31, 28, 2, 9, C.lit));
  else R(c, 27, 29, 7, 7, C.lit);
}

/** Digits sit at the classic positions; `t` is [minus, m, m, s, s]. */
export function clock(c: Ctx, digits: (number | null)[], minus: boolean) {
  R(c, 36, 26, 63, 13, C.lcd);
  if (minus) bigDigit(c, "-", 37, 26, C.lit, C.lcd);
  [48, 60, 78, 90].forEach((x, i) => bigDigit(c, digits[i], x, 26, C.lit, digits[i] == null ? C.lcd : C.dim));
  if (digits[3] != null) (R(c, 73, 29, 2, 2, C.lit), R(c, 73, 34, 2, 2, C.lit));
}

const BAR: string[] = Array.from({ length: 16 }, (_, i) => {
  // top of the meter is red, then orange and yellow, down to green
  const hue = i < 3 ? 6 + i * 6 : i < 8 ? 24 + (i - 3) * 9 : 72 + (i - 8) * 7;
  return `hsl(${hue} ${88 - i}% ${50 - i * 0.9}%)`;
});
export function analyzer(c: Ctx, bars: ArrayLike<number>, peaks: ArrayLike<number>, x = 24, y = 43, h = 16) {
  vizBack(c, x, y, h);
  for (let b = 0; b < 19; b++) {
    const v = Math.round(bars[b] * h);
    for (let j = 0; j < v; j++) R(c, x + b * 4, y + h - 1 - j, 3, 1, BAR[Math.round(((h - 1 - j) * 15) / (h - 1))]);
    const p = Math.round(peaks[b] * h);
    if (p > 0) R(c, x + b * 4, y + h - p, 3, 1, "#a7abb8");
  }
}
export function scope(c: Ctx, wave: ArrayLike<number>, x = 24, y = 43, h = 16) {
  vizBack(c, x, y, h);
  let last = -1;
  const mid = (h - 1) / 2;
  for (let i = 0; i < 76; i++) {
    const v = wave[Math.floor((i / 76) * wave.length)] ?? 0;
    const yy = Math.round(Math.min(h - 1, Math.max(0, mid - v * h * 0.9)));
    const from = last < 0 ? yy : Math.min(last, yy);
    const to = last < 0 ? yy : Math.max(last, yy);
    const near = Math.abs(yy - mid) / mid;
    R(c, x + i, y + from, 1, to - from + 1, near > 0.66 ? "#8fa0c0" : near > 0.33 ? "#c3cede" : "#ffffff");
    last = yy;
  }
}
export function vizBack(c: Ctx, x = 24, y = 43, h = 16) {
  R(c, x, y, 76, h, C.lcd);
  c.fillStyle = "#17202b";
  for (let j = 1; j < h; j += 2) for (let i = 0; i < 76; i += 2) c.fillRect(x + i, y + j, 1, 1);
}

export function lamps(c: Ctx, channels: number | null) {
  const draw = (s: string, x: number, on: boolean) => text(c, s, x, 44, on ? C.lit : "#5a5d7a");
  draw("MONO", 211, channels === 1);
  draw("STEREO", 237, channels != null && channels > 1);
}

/** Volume and balance: a slot whose colour runs from green to red with the level. */
export function levelSlider(c: Ctx, x: number, y: number, w: number, level: number, knob: number, down: boolean) {
  metal(c, x, y, w, 13, [66, 69, 97], [60, 62, 88]);
  const hue = 118 - Math.round(level * 27) * (110 / 27);
  sunken(c, x + 1, y + 4, w - 2, 5, `hsl(${hue} 85% 38%)`);
  R(c, x + 1, y + 4, w - 2, 1, `hsl(${hue} 80% 24%)`);
  R(c, x + 1, y + 6, w - 2, 1, `hsl(${hue} 90% 52%)`);
  const kx = x + Math.round(knob * (w - 14));
  face(c, kx, y + 1, 14, 11, down);
  R(c, kx + 6, y + 3, 1, 7, "#525c6e");
  R(c, kx + 7, y + 3, 1, 7, C.faceHi);
}

/** Small dark button with a lamp: EQ, PL, SHUFFLE, REPEAT, ON, AUTO. */
export function lampButton(c: Ctx, label: string, x: number, y: number, w: number, h: number, on: boolean, down: boolean, half = false) {
  R(c, x, y, w, h, down ? "#2a2c40" : "#50536f");
  bevel(c, x, y, w, h, down ? "#12131e" : "#9094b0", down ? "#6d7190" : "#171824");
  const ly = y + Math.floor((h - 4) / 2);
  R(c, x + 3, ly, 4, 4, "#12131e");
  if (on) (R(c, x + 3, ly, 4, 4, half ? C.gold : C.lit), R(c, x + 3, ly, 2, 1, "#eaffea"));
  else R(c, x + 4, ly + 1, 2, 2, "#1d4a26");
  text(c, label, x + 9, y + Math.floor((h - 5) / 2), "#e6e9f4");
}

/** Repeat has a loop arrow instead of a word; gold with a "1" when repeating one song. */
export function repeatButton(c: Ctx, mode: "off" | "all" | "one", x: number, y: number, down: boolean) {
  lampButton(c, mode === "one" ? "  1" : "", x, y, 28, 15, mode !== "off", down, mode === "one");
  const [i, j, k] = [x + 10, y + 4, "#e6e9f4"];
  R(c, i + 1, j, 6, 1, k);
  R(c, i, j + 1, 1, 5, k);
  R(c, i + 1, j + 6, 6, 1, k);
  if (mode !== "one") (R(c, i + 7, j, 4, 1, k), R(c, i + 7, j + 6, 4, 1, k), R(c, i + 11, j + 1, 1, 5, k));
  // arrow head on the lower run
  R(c, i + 4, j + 4, 1, 5, k);
  R(c, i + 3, j + 5, 1, 3, k);
}

export function seekBar(c: Ctx, pos: number | null, down: boolean) {
  sunken(c, 16, 72, 248, 10, "#0f101a");
  R(c, 18, 76, 244, 1, "#2c2e44");
  R(c, 18, 77, 244, 1, "#44476a");
  if (pos == null) return;
  const x = 16 + Math.round(pos * (248 - 29));
  const g = c.createLinearGradient(0, 72, 0, 82);
  g.addColorStop(0, down ? "#d6b45e" : "#f3dfa4");
  g.addColorStop(1, down ? "#8d6f2c" : "#a5843c");
  c.fillStyle = g;
  c.fillRect(x, 72, 29, 10);
  bevel(c, x, 72, 29, 10, "#fff6d8", "#5e4a1d");
  for (const i of [10, 13, 16]) (R(c, x + i, 74, 1, 6, "#6b5522"), R(c, x + i + 1, 74, 1, 6, "#fff0c2"));
}

export type Transport = "prev" | "play" | "pause" | "stop" | "next" | "eject";
export const TRANSPORT: [Transport, number, number, number, number][] = [
  ["prev", 16, 88, 23, 18], ["play", 39, 88, 23, 18], ["pause", 62, 88, 23, 18],
  ["stop", 85, 88, 23, 18], ["next", 108, 88, 22, 18], ["eject", 136, 89, 22, 16],
];
/** Transport symbol centred on (cx, cy); `s` is its half height. */
function glyph(c: Ctx, k: Transport, cx: number, cy: number, s: number, color: string) {
  const tri = (x: number, dir: 1 | -1) => {
    for (let i = 0; i <= s; i++) R(c, x + (dir === 1 ? i : s - i), cy - (s - i), 1, (s - i) * 2 + 1, color);
  };
  const t = s > 2 ? 2 : 1;
  if (k === "play") tri(cx - (s >> 1), 1);
  else if (k === "prev") (R(c, cx - s, cy - s, t, s * 2 + 1, color), tri(cx - s + t, -1));
  else if (k === "next") (tri(cx - s + 1, 1), R(c, cx + 2, cy - s, t, s * 2 + 1, color));
  else if (k === "pause") (R(c, cx - s + 1, cy - s, t, s * 2 + 1, color), R(c, cx + s - t, cy - s, t, s * 2 + 1, color));
  else if (k === "stop") R(c, cx - s + 1, cy - s + 1, s * 2 - 1, s * 2 - 1, color);
  else {
    for (let i = 0; i <= s; i++) R(c, cx - i, cy - s + i, i * 2 + 1, 1, color);
    R(c, cx - s, cy + 2, s * 2 + 1, t, color);
  }
}
export function transport(c: Ctx, pressed: string | null) {
  R(c, 15, 87, 116, 20, "#12131e");
  R(c, 135, 88, 24, 18, "#12131e");
  for (const [k, x, y, w, h] of TRANSPORT) {
    const down = pressed === k;
    face(c, x, y, w, h, down);
    const o = down ? 1 : 0;
    const [cx, cy] = [x + (w >> 1) + o, y + (h >> 1) - (k === "eject" ? 0 : 0) + o];
    glyph(c, k, cx + 1, cy + 1, 4, "#f4f8fb");
    glyph(c, k, cx, cy, 4, C.ink);
  }
}

// ---------------------------------------------------------------------------
// Rolled-up (shade) strips
// ---------------------------------------------------------------------------

export const SHADE_BTN: [Transport, number, number][] = [["prev", 169, 8], ["play", 177, 10], ["pause", 187, 10], ["stop", 197, 9], ["next", 206, 8], ["eject", 215, 10]];
export function mainShade(c: Ctx, active: boolean, time: string, pos: number | null) {
  metal(c, 0, 0, W, SHADE_H, [58, 60, 86], [30, 31, 48]);
  bevel(c, 0, 0, W, SHADE_H, C.bodyHi, "#0c0d16");
  text(c, "LLAMP", 19, 5, active ? "#fdfbf2" : "#9a9db2");
  R(c, 47, 5, 28, 1, active ? C.gold : "#7c7f96");
  R(c, 47, 8, 28, 1, active ? C.gold : "#7c7f96");
  sunken(c, 79, 3, 38, 8);
  sunken(c, 125, 3, 37, 8);
  text(c, time, 129, 5, C.lit);
  for (const [k, x, w] of SHADE_BTN) glyph(c, k, x + (w >> 1), 7, 2, active ? "#dfe5f0" : "#9a9db2");
  sunken(c, 226, 5, 16, 5, "#0f101a");
  if (pos != null) R(c, 226 + Math.round(pos * 13), 4, 3, 7, C.gold);
}
export function miniAnalyzer(c: Ctx, bars: ArrayLike<number>) {
  R(c, 79, 3, 38, 8, C.lcd);
  for (let b = 0; b < 19; b++) {
    const v = Math.round(bars[b] * 8);
    for (let j = 0; j < v; j++) R(c, 79 + b * 2, 10 - j, 2, 1, BAR[(7 - j) * 2]);
  }
}

// ---------------------------------------------------------------------------
// Equalizer
// ---------------------------------------------------------------------------

export const EQ_X = (i: number) => (i < 0 ? 21 : 78 + i * 18);
export const EQ_Y = 38;
export const EQ_H = 63;

export function eqBody(c: Ctx, labels: string[]) {
  metal(c, 0, 0, W, H);
  bevel(c, 0, 0, W, H, C.bodyHi, "#0c0d16");
  bevel(c, 1, 1, W - 2, H - 2, "#55587a", "#25263a");
  sunken(c, 86, 17, 113, 19);
  text(c, "+12DB", 43, 40, C.label);
  text(c, "+0DB", 46, 67, C.label);
  text(c, "-12DB", 43, 94, C.label);
  for (const y of [42, 69, 96]) (R(c, 70, y, 5, 1, "#8488a5"), R(c, 36, y, 5, 1, "#8488a5"));
  centred(c, "PREAMP", 29, 105, C.label);
  labels.forEach((l, i) => centred(c, l, EQ_X(i) + 7, 105, C.label));
}

const eqHue = (g: number) => (g >= 0 ? 58 - (g / 12) * 56 : 58 + (-g / 12) * 62);
export function eqSlider(c: Ctx, i: number, gain: number, down: boolean, enabled: boolean) {
  const x = EQ_X(i);
  metal(c, x, EQ_Y, 14, EQ_H, [72, 75, 103], [54, 56, 80]);
  const hue = eqHue(gain);
  sunken(c, x + 4, EQ_Y + 1, 5, EQ_H - 2, `hsl(${hue} ${enabled ? 82 : 25}% 34%)`);
  R(c, x + 6, EQ_Y + 1, 1, EQ_H - 2, `hsl(${hue} ${enabled ? 90 : 25}% 52%)`);
  const y = EQ_Y + 1 + Math.round(((12 - gain) / 24) * (EQ_H - 13));
  face(c, x + 1, y, 11, 11, down);
  R(c, x + 3, y + 5, 7, 1, "#525c6e");
  R(c, x + 3, y + 6, 7, 1, C.faceHi);
}

/** The response curve: a smooth line through the ten bands, coloured by height. */
export function eqGraph(c: Ctx, gains: number[], preamp: number, enabled: boolean) {
  R(c, 86, 17, 113, 19, C.lcd);
  for (let i = 0; i < 10; i++) for (let j = 1; j < 19; j += 2) R(c, 88 + i * 12, 17 + j, 1, 1, "#22263a");
  R(c, 86, 17 + Math.round(9 - (preamp / 12) * 9), 113, 1, "#3d4468");
  const row = (g: number) => Math.round(9 - (Math.max(-12, Math.min(12, g)) / 12) * 9);
  let last = -1;
  for (let x = 0; x < 109; x++) {
    const t = x / 12;
    const i = Math.min(8, Math.floor(t));
    const f = t - i;
    const p = (k: number) => gains[Math.min(9, Math.max(0, k))];
    const [a, b, d, e] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
    const g = 0.5 * (2 * b + (d - a) * f + (2 * a - 5 * b + 4 * d - e) * f * f + (3 * b - a - 3 * d + e) * f * f * f);
    const y = row(g);
    const [lo, hi] = last < 0 ? [y, y] : [Math.min(last, y), Math.max(last, y)];
    for (let yy = lo; yy <= hi; yy++) R(c, 88 + x, 17 + yy, 1, 1, enabled ? `hsl(${2 + (yy / 18) * 118} 90% 52%)` : "#6a6f88");
    last = y;
  }
}

export function eqShade(c: Ctx, active: boolean, vol: number, bal: number) {
  titlebar(c, "LLAMP EQUALIZER", active, SHADE_H, 18, 59);
  sunken(c, 61, 5, 97 - 61, 4, "#0f101a");
  metal(c, 58, 1, 194, 12, [52, 54, 78], [32, 33, 51]);
  text(c, "EQUALIZER", 60, 5, active ? "#fdfbf2" : "#9a9db2");
  sunken(c, 112, 5, 72, 4, `hsl(${118 - vol * 110} 85% 34%)`);
  sunken(c, 192, 5, 50, 4, `hsl(${118 - Math.abs(bal) * 110} 85% 34%)`);
  R(c, 112 + Math.round(vol * 69), 4, 3, 6, C.faceHi);
  R(c, 192 + Math.round(((bal + 1) / 2) * 47), 4, 3, 6, C.faceHi);
}

/** Plain silver button with a caption, used by PRESETS and the playlist. */
export function captionButton(c: Ctx, lines: string[], x: number, y: number, w: number, h: number, down: boolean) {
  face(c, x, y, w, h, down);
  const o = down ? 1 : 0;
  const top = y + Math.round((h - lines.length * 6) / 2) + o;
  lines.forEach((l, i) => centred(c, l, x + w / 2 + o - 0.5, top + i * 6 + (lines.length === 1 ? 0 : 0), C.ink));
}

// ---------------------------------------------------------------------------
// Playlist frame (rows are real text, laid over the black area)
// ---------------------------------------------------------------------------

export const PL_TOP = 20;
export const PL_BOTTOM = 38;
export const PL_LEFT = 12;
export const PL_RIGHT = 19;
export type PlMenu = "add" | "rem" | "sel" | "misc" | "list";
export const PL_BUTTONS: [PlMenu, number, string[]][] = [
  ["add", 14, ["+", "ADD"]], ["rem", 43, ["-", "REM"]], ["sel", 72, ["SEL"]], ["misc", 101, ["MISC"]], ["list", 231, ["LIST", "OPTS"]],
];
export const PL_MINI: [Transport, number, number][] = [["prev", 131, 8], ["play", 139, 9], ["pause", 148, 9], ["stop", 157, 9], ["next", 166, 8], ["eject", 174, 10]];

export function plBody(c: Ctx, h: number) {
  metal(c, 0, 0, W, h, [72, 75, 103], [43, 44, 66]);
  bevel(c, 0, 0, W, h, C.bodyHi, "#0c0d16");
  sunken(c, PL_LEFT, PL_TOP, W - PL_LEFT - PL_RIGHT, h - PL_TOP - PL_BOTTOM);
  sunken(c, W - 15, PL_TOP, 8, h - PL_TOP - PL_BOTTOM, "#0f101a");
  sunken(c, 131, h - 29, 92, 9);
  sunken(c, 188, h - 16, 35, 9);
  for (const [k, x, w] of PL_MINI) glyph(c, k, x + (w >> 1), h - 12, 2, "#dfe5f0");
  // Resize grip
  for (let i = 0; i < 4; i++) for (let j = 0; j <= i; j++) (R(c, W - 5 - j * 3, h - 14 + i * 3, 1, 1, C.bodyHi), R(c, W - 4 - j * 3, h - 13 + i * 3, 1, 1, "#12131e"));
}
export function plScroll(c: Ctx, h: number, pos: number, down: boolean) {
  const track = h - PL_TOP - PL_BOTTOM;
  R(c, W - 15, PL_TOP, 8, track, "#0f101a");
  const y = PL_TOP + Math.round(pos * (track - 18));
  const g = c.createLinearGradient(W - 15, 0, W - 7, 0);
  g.addColorStop(0, down ? "#d6b45e" : "#f3dfa4");
  g.addColorStop(1, down ? "#8d6f2c" : "#a5843c");
  c.fillStyle = g;
  c.fillRect(W - 15, y, 8, 18);
  bevel(c, W - 15, y, 8, 18, "#fff6d8", "#5e4a1d");
  for (const j of [6, 9, 12]) R(c, W - 13, y + j, 4, 1, "#6b5522");
}
export function plShade(c: Ctx) {
  metal(c, 0, 0, W, SHADE_H, [58, 60, 86], [30, 31, 48]);
  bevel(c, 0, 0, W, SHADE_H, C.bodyHi, "#0c0d16");
  sunken(c, 6, 3, 240, 8);
}
