// A small bitmap font drawn for Llamp's Throwback skin: 5x5 glyphs on a 5x6
// grid (the grid classic players used; M and W are one pixel wider), plus the seven-segment clock digits.
// Each glyph is five rows, "#" for a lit pixel.

const CHAR_W = 5;

const G: Record<string, string> = {
  A: ".##.|#..#|####|#..#|#..#",
  B: "###.|#..#|###.|#..#|###.",
  C: ".###|#...|#...|#...|.###",
  D: "###.|#..#|#..#|#..#|###.",
  E: "####|#...|###.|#...|####",
  F: "####|#...|###.|#...|#...",
  G: ".###|#...|#.##|#..#|.###",
  H: "#..#|#..#|####|#..#|#..#",
  I: ".###|..#.|..#.|..#.|.###",
  J: "...#|...#|...#|#..#|.##.",
  K: "#..#|#.#.|##..|#.#.|#..#",
  L: "#...|#...|#...|#...|####",
  M: "#...#|##.##|#.#.#|#...#|#...#",
  N: "#..#|##.#|#.##|#..#|#..#",
  O: ".##.|#..#|#..#|#..#|.##.",
  P: "###.|#..#|###.|#...|#...",
  Q: ".##.|#..#|#..#|#.#.|.#.#",
  R: "###.|#..#|###.|#.#.|#..#",
  S: ".###|#...|.##.|...#|###.",
  T: ".###|..#.|..#.|..#.|..#.",
  U: "#..#|#..#|#..#|#..#|.##.",
  V: "#..#|#..#|#..#|.##.|.##.",
  W: "#...#|#...#|#.#.#|##.##|#...#",
  X: "#..#|.##.|.##.|.##.|#..#",
  Y: ".#.#|.#.#|..#.|..#.|..#.",
  Z: "####|..#.|.#..|#...|####",
  "0": ".##.|#.##|##.#|#..#|.##.",
  "1": "..#.|.##.|..#.|..#.|.###",
  "2": "###.|...#|.##.|#...|####",
  "3": "###.|...#|.##.|...#|###.",
  "4": "#..#|#..#|####|...#|...#",
  "5": "####|#...|###.|...#|###.",
  "6": ".##.|#...|###.|#..#|.##.",
  "7": "####|...#|..#.|.#..|.#..",
  "8": ".##.|#..#|.##.|#..#|.##.",
  "9": ".##.|#..#|.###|...#|.##.",
  ".": "....|....|....|....|.#..",
  ",": "....|....|....|..#.|.#..",
  ":": "....|.#..|....|.#..|....",
  ";": "....|.#..|....|.#..|#...",
  "-": "....|....|.##.|....|....",
  "+": "....|..#.|.###|..#.|....",
  "*": "....|.#.#|..#.|.#.#|....",
  "=": "....|.###|....|.###|....",
  _: "....|....|....|....|####",
  "(": "..#.|.#..|.#..|.#..|..#.",
  ")": ".#..|..#.|..#.|..#.|.#..",
  "[": ".##.|.#..|.#..|.#..|.##.",
  "]": ".##.|..#.|..#.|..#.|.##.",
  "/": "...#|..#.|..#.|.#..|#...",
  "\\": "#...|.#..|.#..|..#.|...#",
  "'": ".#..|.#..|....|....|....",
  '"': "#.#.|#.#.|....|....|....",
  "!": ".#..|.#..|.#..|....|.#..",
  "?": "###.|...#|.##.|....|.#..",
  "&": ".#..|#.#.|.#..|#.##|.##.",
  "%": "#..#|..#.|.#..|#..#|....",
  "#": ".#.#|####|.#.#|####|.#.#",
  "@": ".##.|#.##|#.##|#...|.##.",
  $: ".###|#.#.|.##.|.#.#|###.",
  "^": ".#..|#.#.|....|....|....",
  "<": "..#.|.#..|#...|.#..|..#.",
  ">": "#...|.#..|..#.|.#..|#...",
  "|": ".#..|.#..|.#..|.#..|.#..",
  "~": "....|.#.#|#.#.|....|....",
};
const ALIAS: Record<string, string> = {
  "‘": "'", "’": "'", "`": "'", "´": "'", "“": '"', "”": '"', "–": "-", "—": "-", "·": "-", "•": "*", "×": "X", "…": "...",
  "{": "(", "}": ")", "ß": "SS", "Æ": "AE", "Œ": "OE", "Ø": "O", "Đ": "D", "Ł": "L", "Þ": "TH",
};

/** Upper-cases and strips accents, so the result only uses glyphs that exist. */
export function fold(s: string): string {
  let out = "";
  for (const c of s.replace(/ß/g, "ss").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")) {
    const m = ALIAS[c] ?? c;
    out += [...m].map((x) => (x === " " || G[x] ? x : "?")).join("");
  }
  return out;
}
/** True when the bitmap font can show this text without turning letters into "?". */
export const canShow = (s: string) => (fold(s).match(/\?/g)?.length ?? 0) <= (s.match(/\?/g)?.length ?? 0);

const advance = (ch: string) => (ch === "M" || ch === "W" ? CHAR_W + 1 : CHAR_W);
export const textWidth = (s: string) => [...fold(s)].reduce((w, ch) => w + advance(ch), 0);

export function text(c: CanvasRenderingContext2D, s: string, x: number, y: number, color: string) {
  c.fillStyle = color;
  for (const ch of fold(s)) {
    const g = G[ch];
    if (g) g.split("|").forEach((row, j) => [...row].forEach((p, i) => p === "#" && c.fillRect(x + i, y + j, 1, 1)));
    x += advance(ch);
  }
}
export const centred = (c: CanvasRenderingContext2D, s: string, cx: number, y: number, color: string) =>
  text(c, s, Math.round(cx - (textWidth(s) - 1) / 2), y, color);

// Segments of a 9x13 digit as [x, y, w, h].
const SEG = {
  a: [2, 0, 5, 2], b: [7, 1, 2, 5], c: [7, 7, 2, 5], d: [2, 11, 5, 2], e: [0, 7, 2, 5], f: [0, 1, 2, 5], g: [2, 6, 5, 1],
} as const;
const DIGIT = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];

/** One clock digit; unlit segments show faintly, like a real LCD. "-" draws a minus. */
export function bigDigit(c: CanvasRenderingContext2D, d: number | "-" | null, x: number, y: number, on: string, off: string) {
  const lit = d === "-" ? "g" : d == null ? "" : DIGIT[d];
  for (const [k, [sx, sy, w, h]] of Object.entries(SEG)) {
    if (d === "-" && k !== "g") continue;
    c.fillStyle = lit.includes(k) ? on : off;
    c.fillRect(x + sx, y + sy, w, h);
  }
}
