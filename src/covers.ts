// Generated stand-in artwork for tracks, albums and artists without a cover.
// Deterministic: the same album always gets the same picture.

import type { Track } from "./api";

const PALETTES: [string, string, string][] = [
  ["#2b1a4a", "#a8326e", "#ff8a3d"],
  ["#10283d", "#1f6f8b", "#7fd1c7"],
  ["#2a1410", "#9b3d12", "#f7b731"],
  ["#141b33", "#4b3fa8", "#c06cf0"],
  ["#0f2a20", "#2f8f5b", "#d4e86a"],
  ["#311018", "#b3243f", "#ff9e7a"],
  ["#1a1f2b", "#46556e", "#d8dee9"],
  ["#2b2410", "#a07a12", "#ffe08a"],
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function initials(label: string): string {
  const words = label.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "♪";
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
}

const escXml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cache = new Map<string, string>();

/** Square cover: gradient, vinyl grooves and the title's initials. */
export function genericCover(seed: string, label: string, round = false): string {
  const key = `${seed}|${label}|${round}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const h = hash(seed);
  const [c0, c1, c2] = PALETTES[h % PALETTES.length];
  const angle = (h >> 8) % 360;
  const cx = 150 + (((h >> 4) % 60) - 30);
  const cy = 150 + (((h >> 12) % 60) - 30);
  const grooves = Array.from({ length: 7 }, (_, i) => `<circle cx="${cx}" cy="${cy}" r="${40 + i * 22}" fill="none" stroke="#fff" stroke-opacity="${0.05 + (i % 2) * 0.03}" stroke-width="1.5"/>`).join("");
  const text = escXml(initials(label));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">
<defs><linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)"><stop offset="0" stop-color="${c0}"/><stop offset=".6" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
<radialGradient id="v" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient></defs>
${round ? '<clipPath id="c"><circle cx="150" cy="150" r="150"/></clipPath><g clip-path="url(#c)">' : "<g>"}
<rect width="300" height="300" fill="url(#g)"/>${grooves}<rect width="300" height="300" fill="url(#v)"/>
<text x="150" y="${round ? 172 : 176}" text-anchor="middle" font-family="Inter, Ubuntu, sans-serif" font-size="${round ? 84 : 92}" font-weight="800" fill="#fff" fill-opacity=".92" letter-spacing="-2">${text}</text>
</g></svg>`;
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  cache.set(key, url);
  return url;
}

/** Stand-in cover for a track: shared by every track on the same album. */
/** Cover used for songs without artwork: one of the pixel-art llamas, or a generated cover. */
export type DefaultCover = "navy" | "neon" | "generated";
let defaultCover: DefaultCover = "navy";
export const setDefaultCover = (c: DefaultCover) => (defaultCover = c);
export const LLAMA_COVERS: Record<Exclude<DefaultCover, "generated">, string> = {
  navy: "/covers/llama-navy.png",
  neon: "/covers/llama-neon.png",
};

export function trackFallback(t: Track): string {
  if (defaultCover !== "generated") return LLAMA_COVERS[defaultCover];
  const album = t.album?.trim();
  const artist = t.artist?.trim();
  if (album) return genericCover(`album:${album}|${artist ?? ""}`, album);
  return genericCover(`track:${t.path}`, t.title);
}
