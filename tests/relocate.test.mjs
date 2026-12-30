// Run: npx tsc --ignoreConfig src/relocate.ts --outDir /tmp/reloc --module es2020 --target es2020 && node tests/relocate.test.mjs
import assert from "node:assert/strict";
const { relocate } = await import("/tmp/reloc/relocate.js");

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
console.log("relocate: all checks passed");
