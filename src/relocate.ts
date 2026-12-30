import { baseName, slashed } from "./paths.ts";

/**
 * Works out where missing files went inside `files` (everything found in the chosen folder):
 * 1. by file name, preferring the candidate whose folders match the most ("Artist/Album/03 Song.mp3");
 * 2. by the folder move that those matches reveal ("/media/old/Music" → "/home/me/Music"),
 *    which also finds files whose names are shared by many songs.
 * Returns old path → new path.
 */
export function relocate(missing: string[], files: string[]): Map<string, string> {
  const parts = (p: string) => slashed(p).split("/").filter(Boolean);
  /** The folder left after dropping the last `n` parts. */
  const above = (p: string, n: number) => slashed(p).split("/").slice(0, -n).join("/");
  const lower = new Map<string, string>(); // case-insensitive lookup of found files
  const byName = new Map<string, string[]>();
  for (const f of files) {
    lower.set(slashed(f).toLowerCase(), f);
    const n = baseName(f).toLowerCase();
    const l = byName.get(n);
    l ? l.push(f) : byName.set(n, [f]);
  }
  const found = new Map<string, string>();
  const moves = new Map<string, { to: string; votes: number }>();
  for (const old of missing) {
    const cands = byName.get(baseName(old).toLowerCase());
    if (!cands) continue;
    const op = parts(old).map((x) => x.toLowerCase());
    let best = 0;
    let pick: string | null = null;
    let tie = false;
    for (const c of cands) {
      const cp = parts(c).map((x) => x.toLowerCase());
      let k = 0;
      while (k < op.length && k < cp.length && op[op.length - 1 - k] === cp[cp.length - 1 - k]) k++;
      if (k > best) (best = k), (pick = c), (tie = false);
      else if (k === best) tie = true;
    }
    // A bare file name is only trusted when exactly one file has it.
    if (!pick || tie || (best < 2 && cands.length > 1)) continue;
    found.set(old, pick);
    if (best >= 2) {
      const from = above(old, best);
      const to = above(pick, best);
      const m = moves.get(from);
      if (m && m.to === to) m.votes++;
      else if (!m) moves.set(from, { to, votes: 1 });
    }
  }
  const ranked = [...moves].sort((a, b) => b[1].votes - a[1].votes || b[0].length - a[0].length);
  for (const old of missing) {
    if (found.has(old)) continue;
    for (const [from, { to }] of ranked) {
      const o = slashed(old);
      if (!o.startsWith(from + "/")) continue;
      const hit = lower.get((to + o.slice(from.length)).toLowerCase());
      if (hit) {
        found.set(old, hit);
        break;
      }
    }
  }
  return found;
}

