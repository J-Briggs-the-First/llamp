// Run: node tests/relocate.test.mjs (Node 22.18 or newer)
import assert from "node:assert/strict";
const { relocate } = await import("../src/relocate.ts");
const { baseName } = await import("../src/paths.ts");

const files = [
  "/home/me/Music/Aurora Vale/First Light/01.mp3",
  "/home/me/Music/Aurora Vale/First Light/02.mp3",
  "/home/me/Music/Delta Moth/First Light/01.mp3",
  "/home/me/Music/Delta Moth/Second/01.mp3",
  "/home/me/Music/Loose/Unique Song.flac",
  "/home/me/Music/juniper fall/first light/03.mp3",
];
const missing = [
  "/media/old/Music/Aurora Vale/First Light/02.mp3", // folder structure match
  "/media/old/Music/Delta Moth/First Light/01.mp3", // "01.mp3" is shared: folders decide
  "/somewhere/else/Unique Song.flac", // unique name: trusted
  "/media/old/Music/Juniper Fall/First Light/03.mp3", // different case
  "/media/old/Music/Nobody/Gone.mp3", // not there
  "/x/01.mp3", // ambiguous: skipped
];
const r = relocate(missing, files);
assert.equal(r.get(missing[0]), files[1]);
assert.equal(r.get(missing[1]), files[2]);
assert.equal(r.get(missing[2]), files[4]);
assert.equal(r.get(missing[3]), files[5]);
assert.equal(r.has(missing[4]), false);
assert.equal(r.has(missing[5]), false);

// Windows paths, including a library that came from Linux and one on a network share.
const winFiles = ["D:\\Music\\Aurora Vale\\First Light\\01.mp3", "D:\\Music\\Aurora Vale\\First Light\\02.mp3", "D:\\Music\\Delta Moth\\Second\\01.mp3", "D:\\Music\\Delta Moth\\Second\\02.mp3"];
for (const root of ["C:\\Users\\me\\Music\\", "\\\\nas\\music\\", "/home/me/Music/"]) {
  const sep = root.startsWith("/") ? "/" : "\\";
  const old = [["Aurora Vale", "First Light", "02.mp3"], ["Delta Moth", "Second", "01.mp3"]].map((p) => root + p.join(sep));
  const w = relocate(old, winFiles);
  assert.equal(w.get(old[0]), winFiles[1], root);
  assert.equal(w.get(old[1]), winFiles[2], root);
}
assert.equal(baseName("C:\\Music\\a.mp3"), "a.mp3");
assert.equal(baseName("/home/me/AC\\DC.mp3"), "AC\\DC.mp3");
console.log("relocate: all checks passed");
