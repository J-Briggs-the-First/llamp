// Drives the real app through a mixed playlist against a simulated Spotify.
// Needs a debug build (pnpm tauri build --debug --no-bundle), a display and a D-Bus session:
//   xvfb-run -a dbus-run-session -- node tests/spotify/mixed.mjs [scenario] [screenshot.png]
// Scenarios: straight, controls, problems. They can run at the same time.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startMock, CATALOG } from "./mock.mjs";

const scenario = process.argv[2] ?? "straight";
const shot = process.argv[3];
const port = 18000 + (process.pid % 2000);
const mock = startMock(port);
const dir = mkdtempSync(join(tmpdir(), "llamp-spotify-"));
const data = join(dir, "data/app.llamp.player");
mkdirSync(data, { recursive: true });
mkdirSync(join(dir, "bin"));
// "Opening Spotify" reaches the simulated app instead of a real one.
writeFileSync(join(dir, "bin/xdg-open"), `#!/bin/sh\necho "$1" >> ${dir}/opened\n`);
chmodSync(join(dir, "bin/xdg-open"), 0o755);

function wav(name, secs) {
  const rate = 8000, n = rate * secs, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.sin(i / 5) * 4000, 44 + i * 2);
  const p = join(dir, name);
  writeFileSync(p, b);
  return p;
}
const remote = (id, title, artist, duration) => ({ path: `spotify:track:${id}`, title, artist, duration, source: "spotify", missing: true, spotifyUri: `spotify:track:${id}` });
const L1 = wav("Opening.wav", scenario === "straight" ? 4 : 40);
const L2 = wav("Middle.wav", 4);
const tracks = [
  remote("S1", "Harbour Lights", "Aurora Vale", 8),
  { path: "/gone/Paper Boats.mp3", title: "Paper Boats", artist: "Delta Moth", duration: 7, missing: true },
  { path: "/gone/Nowhere.mp3", title: "Nowhere To Be Found", artist: "Nobody", duration: 7, missing: true },
  { path: L2, title: "Middle", artist: "Local Band", duration: 4 },
  remote("S2", "Slow Orbit", "Juniper Fall", scenario === "controls" ? 60 : 9),
];
writeFileSync(join(data, "library.json"), JSON.stringify({ playlists: [{ id: "mix", name: "Mixed", tracks }], library: [], history: [], queue: [] }));
const scope = "user-read-playback-state user-modify-playback-state";
writeFileSync(join(data, "spotify.json"), JSON.stringify({ client_id: "x".repeat(32), access_token: "t", refresh_token: "r", expires_at: 9999999999, user: "Tester", scope }));

const app = spawn(resolve("src-tauri/target/debug/llamp"), [L1], {
  env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, XDG_DATA_HOME: join(dir, "data"), XDG_CACHE_HOME: join(dir, "cache"), WEBKIT_DISABLE_DMABUF_RENDERER: "1", LLAMP_TEST_SPOTIFY_API: `http://127.0.0.1:${port}` },
  stdio: ["ignore", "ignore", process.env.VERBOSE ? "inherit" : "ignore"],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUS = ["--session", "--dest", "org.mpris.MediaPlayer2.llamp", "--object-path", "/org/mpris/MediaPlayer2", "--method"];
const gd = (...a) => execFileSync("gdbus", ["call", ...BUS, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const press = (m) => gd(`org.mpris.MediaPlayer2.Player.${m}`);
function look() {
  try {
    const o = gd("org.freedesktop.DBus.Properties.GetAll", "org.mpris.MediaPlayer2.Player");
    return { state: /'PlaybackStatus': <'(\w+)'/.exec(o)?.[1], title: /'xesam:title': <'([^']*)'/.exec(o)?.[1], pos: +(/'Position': <(?:int64 )?(\d+)/.exec(o)?.[1] ?? 0) / 1e6 };
  } catch {
    return {};
  }
}
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const l = look();
    if (fn(l)) return l;
    if (Date.now() > end) throw new Error(`timed out: ${what}; now ${JSON.stringify(l)}\n${mock.s.log.map((x) => JSON.stringify(x)).join("\n")}`);
    await sleep(60);
  }
}
const playing = (title) => (l) => l.state === "Playing" && l.title === title;
const sounds = () => mock.s.log.filter((x) => x.e === "sound").map((x) => x.uri.split(":")[2]);

const scenarios = {
  async straight() {
    mock.s.open = true;
    const seen = [];
    let overlap = 0;
    const watch = setInterval(() => {
      const l = look();
      if (l.state === "Playing" && l.title !== seen.at(-1)) seen.push(l.title);
      if (l.state === "Playing" && ["Opening", "Middle"].includes(l.title) && mock.s.playing) overlap++;
    }, 80);
    await until("local song", playing("Opening"), 25000);
    press("Next");
    await until("first Spotify song", playing("Harbour Lights"));
    if (shot) await sleep(2500), execFileSync("import", ["-window", "root", shot]);
    await until("searched song", playing("Paper Boats"));
    await until("local song in the middle", playing("Middle"));
    await until("last Spotify song", playing("Slow Orbit"));
    await until("back to a local song", playing("Opening"), 20000);
    await until("the end", (l) => l.state === "Stopped", 20000);
    clearInterval(watch);
    assert.deepEqual(sounds(), ["S1", "M1", "S2"], "nothing Spotify picked itself was heard");
    assert.equal(overlap, 0, "local and Spotify never overlap");
    const cuts = mock.s.log.filter((x) => x.e === "silent").map((x) => [x.uri, x.at]);
    for (const [uri, at] of cuts) assert.ok(at > { S1: 8000, M1: 7000, S2: 9000 }[uri.split(":")[2]] - 700, `${uri} cut at ${at}`);
    console.log("played:", seen.join(" > "), "\nstopped at (ms):", JSON.stringify(cuts));
  },
  async controls() {
    mock.s.open = true;
    CATALOG["spotify:track:S2"].ms = 60000;
    await until("local song", playing("Opening"), 25000);
    press("Next");
    await until("Spotify song", playing("Harbour Lights"));
    await sleep(1500);
    press("Pause");
    await until("paused", (l) => l.state === "Paused");
    assert.equal(mock.s.playing, false);
    await sleep(1500);
    press("Play");
    await until("resumed", playing("Harbour Lights"));
    assert.equal(mock.s.playing, true);
    assert.deepEqual(sounds(), ["S1", "S1"]);
    assert.ok(mock.pos() < 5000 && mock.pos() > 1000, "resumed where it was");
    gd("org.mpris.MediaPlayer2.Player.Seek", "--", "-5000000"); // back one step
    await sleep(700);
    assert.ok(mock.pos() < 2500, `seek reached Spotify: ${mock.pos()}`);
    // Fast skipping: only the last choice may be left playing.
    press("Next"); press("Next"); press("Previous"); press("Next");
    await sleep(3000);
    const l = look();
    assert.equal(mock.s.playing && ["Middle", "Opening"].includes(l.title), false, "no overlap after fast skipping");
    // Paused from the Spotify app itself: Llamp follows.
    while (look().title !== "Slow Orbit") press("Next"), await sleep(900);
    await until("last Spotify song", playing("Slow Orbit"));
    mock.set("spotify:track:S2", false, mock.pos());
    await until("follows a pause made in Spotify", (l) => l.state === "Paused", 8000);
    press("Play");
    await until("resumed", playing("Slow Orbit"));
    // The person picks something else in Spotify: Llamp steps back and leaves it alone.
    mock.s.base = 0;
    await sleep(1300);
    mock.set("spotify:track:AUTO", true, 0);
    await until("lets go", (l) => l.state === "Paused", 9000);
    await sleep(500);
    assert.equal(mock.s.uri, "spotify:track:AUTO");
    assert.equal(mock.s.playing, true, "the person's own music keeps playing");
    press("Play");
    await until("takes the song back", playing("Slow Orbit"));
    assert.equal(mock.s.uri, "spotify:track:S2");
    press("Next");
    await until("back to local", playing("Opening"));
    assert.equal(mock.s.playing, false);
    // Closing Llamp also stops what it was playing in Spotify.
    press("Next");
    await until("Spotify song", playing("Harbour Lights"));
    gd("org.mpris.MediaPlayer2.Quit");
    await sleep(1500);
    assert.equal(mock.s.playing, false, "silent after closing");
  },
  async problems() {
    await until("local song", playing("Opening"), 25000);
    // Spotify is closed: Llamp opens it, waits, then plays.
    press("Next");
    await sleep(2500);
    assert.equal(readFileSync(`${dir}/opened`, "utf8").trim(), "spotify:");
    mock.s.open = true;
    await until("plays once Spotify is open", playing("Harbour Lights"));
    // Spotify is closed mid-song: pause, don't race through the list.
    await sleep(500);
    mock.s.open = false;
    mock.s.playing = false;
    await until("pauses", (l) => l.state === "Paused" && l.title === "Harbour Lights", 12000);
    mock.s.open = true;
    press("Play");
    await until("carries on", playing("Harbour Lights"));
    // A song that Spotify refuses is stepped over.
    mock.s.block = (k) => (k === "PUT /me/player/play" ? [403, "Player command failed: Restriction violated", "UNKNOWN"] : null);
    press("Next");
    await until("skips to the next local song", playing("Middle"));
    // No Premium: stop and explain instead of skipping everything.
    mock.s.block = (k) => (k === "PUT /me/player/play" ? [403, "Player command failed: Premium required", "PREMIUM_REQUIRED"] : null);
    await sleep(300);
    press("Next");
    await until("stops", (l) => l.state === "Stopped");
    await sleep(1500);
    assert.equal(look().state, "Stopped");
  },
};

let code = 0;
try {
  await scenarios[scenario]();
  console.log(`${scenario}: passed`);
} catch (e) {
  console.error(`${scenario}: FAILED\n`, e.message);
  try { execFileSync("import", ["-window", "root", `/tmp/fail-${scenario}.png`]); } catch {}
  code = 1;
}
app.kill();
mock.stop();
process.exit(code);
