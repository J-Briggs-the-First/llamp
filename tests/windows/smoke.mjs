// Installs the freshly built Llamp on a Windows machine, uses it through its own
// window (through a build that differs only in its debugging port), and uninstalls it. Run by .github/workflows/windows.yml.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const { chromium } = createRequire(path.join(process.env.RUNNER_TEMP, "pw", "x.js"))("playwright-core");
const root = path.resolve(import.meta.dirname, "../..");
const out = path.join(root, "tests/windows/out");
fs.mkdirSync(out, { recursive: true });

const step = async (name, fn) => {
  const t = Date.now();
  const r = await fn();
  console.log(`ok  ${name} (${Date.now() - t} ms)`);
  return r;
};
const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      if ((last = await fn())) return last;
    } catch (e) {
      last = e;
    }
    await sleep(200);
  }
  throw new Error(`Timed out: ${what} (last: ${last})`);
};

// Music: three tones of different lengths, a folder cover, and a playlist naming them carelessly.
const music = path.join(process.env.RUNNER_TEMP, "Müsic & More", "Album");
fs.mkdirSync(music, { recursive: true });
const wav = (name, secs, hz) => {
  const rate = 44100;
  const n = rate * secs;
  const b = Buffer.alloc(44 + n * 4);
  b.write("RIFF", 0), b.writeUInt32LE(36 + n * 4, 4), b.write("WAVEfmt ", 8), b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20), b.writeUInt16LE(2, 22), b.writeUInt32LE(rate, 24), b.writeUInt32LE(rate * 4, 28);
  b.writeUInt16LE(4, 32), b.writeUInt16LE(16, 34), b.write("data", 36), b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 9000);
    b.writeInt16LE(v, 44 + i * 4), b.writeInt16LE(v, 46 + i * 4);
  }
  fs.writeFileSync(path.join(music, name), b);
};
wav("Alpha.wav", 60, 220);
wav("Bravo.wav", 70, 330);
wav("Charlie.wav", 80, 440);
fs.copyFileSync(path.join(root, "public/covers/llama-neon.png"), path.join(music, "cover.png"));
const list = path.join(path.dirname(music), "Mix.m3u8");
fs.writeFileSync(list, "#EXTM3U\nALBUM/charlie.wav\n.\\Album\\Alpha.wav\nD:\\gone\\Missing.mp3\n");

const local = process.env.LOCALAPPDATA;
const exe = path.join(local, "Llamp", "llamp.exe");
let app, browser, page, log = "";

async function start(...args) {
  log = "";
  app = spawn(exe, args);
  app.stderr.on("data", (d) => (log += d));
  browser = await until("window opens", () => chromium.connectOverCDP("http://127.0.0.1:9333"), 60000);
  page = await until("page loads", () => browser.contexts()[0].pages().find((p) => p.url().includes("tauri.localhost")));
  await page.waitForSelector("#status-right:not(:empty)", { timeout: 30000 });
}
async function quit() {
  const gone = new Promise((r) => app.once("exit", r));
  await page.click("#win-close").catch(() => {}); // the page goes away mid-click
  await Promise.race([gone, sleep(15000).then(() => assert.fail("Llamp did not close"))]);
  await browser.close().catch(() => {});
}
const titles = () => page.$$eval("#track-rows .row", (r) => r.sort((a, b) => a.dataset.i - b.dataset.i).map((x) => x.innerText));
const has = (rows, ...names) => rows.length === names.length && rows.every((r, i) => r.toLowerCase().includes(names[i].toLowerCase()));
const smtc = (action = "") =>
  execFileSync("powershell", ["-NoProfile", "-File", path.join(root, "tests/windows/media-session.ps1"), action], { encoding: "utf8" }).trim();

const desktop = (file) =>
  execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save('${path.join(out, file)}')`]);

try {
  const dir = path.join(root, "built/llamp-windows-installer");
  const setup = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith("-setup.exe")));
  await step("installs without asking for an administrator", () => {
    execFileSync(setup, ["/S"]);
    assert.ok(fs.existsSync(exe), `${exe} missing`);
  });

  await step("the installed app opens its window and stays open", async () => {
    const real = spawn(exe);
    const title = () => execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${real.pid}).MainWindowTitle`], { encoding: "utf8" }).trim();
    await until("window", () => title() === "Llamp", 30000);
    await sleep(6000);
    desktop("installed-app.png");
    assert.equal(real.exitCode, null);
    const gone = new Promise((r) => real.once("exit", r));
    execFileSync("taskkill", ["/PID", String(real.pid), "/T", "/F"]);
    await gone;
    await sleep(1000);
    fs.copyFileSync(path.join(root, "built/test-build-not-for-use/llamp.exe"), exe);
  });

  await step("opens a folder given on the command line", async () => {
    await start(music);
    await until("three songs", async () => has(await titles(), "Alpha", "Bravo", "Charlie"));
  });
  await step("plays", async () => {
    await until("clock moves", async () => /0:0[2-9]/.test(await page.innerText("#np-time")));
    assert.equal(await page.innerText("#np-title"), "Alpha");
    if (process.env.EXPECT_SOUND) assert.doesNotMatch(log, /no audio output/);
    console.log(`    sound card: ${/no audio output/.test(log) ? "none, silent clock" : "yes"}`);
  });
  await step("shows cover art from the folder", () =>
    until("cover", () => page.$eval("#np-art", (i) => i.src.includes("cover.localhost") && i.naturalWidth > 0)));
  await page.screenshot({ path: path.join(out, "playing.png") });

  await step("reports the song to Windows and obeys media keys", async () => {
    await until("session", () => /Alpha\|Playing/.test(smtc()));
    smtc("next");
    await until("next song", async () => (await page.innerText("#np-title")) === "Bravo");
    smtc("pause");
    await until("paused", () => /Bravo\|Paused/.test(smtc()));
  });

  await step("reorders songs by dragging", async () => {
    const box = async (t) => (await page.locator("#track-rows .row", { hasText: t }).boundingBox());
    const a = await box("Charlie");
    const b = await box("Alpha");
    await page.mouse.move(a.x + 200, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 200, b.y + b.height / 2, { steps: 10 });
    await page.mouse.up();
    await until("new order", async () => has(await titles(), "Charlie", "Alpha", "Bravo"));
  });
  await step("reorders columns by dragging", async () => {
    const heads = () => page.$$eval("#thead [data-sort]", (h) => h.map((x) => x.dataset.sort));
    const [first, second] = await heads();
    const a = await page.locator(`#thead [data-sort="${first}"]`).boundingBox();
    const b = await page.locator(`#thead [data-sort="${second}"]`).boundingBox();
    await page.mouse.move(a.x + 10, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 5, b.y + b.height / 2, { steps: 10 });
    await page.mouse.up();
    await until("columns swapped", async () => (await heads())[0] === second);
  });
  await step("F5 does not reload the window", async () => {
    await page.evaluate(() => (window.__same = true));
    await page.keyboard.press("F5");
    await sleep(1000);
    assert.equal(await page.evaluate(() => window.__same), true);
  });
  await step("maximises and closes", async () => {
    const w = await page.evaluate(() => innerWidth);
    await page.click("#win-max");
    if (await until("bigger", () => page.evaluate((x) => innerWidth !== x, w), 5000).catch(() => false)) await page.click("#win-max");
    else console.log("    (window size did not change on this screen)");
    await sleep(1000);
    await quit();
  });

  await step("remembers the library and imports a playlist", async () => {
    await start(list);
    await until("playlist", async () => has(await titles(), "Charlie", "Alpha", "Missing"));
    const n = await page.innerText("#status-right");
    assert.match(n, /^3 tracks/, n); // the same files, not second copies
    await page.screenshot({ path: path.join(out, "playlist.png") });
    await quit();
  });

  await step("uninstalls", async () => {
    execFileSync(path.join(local, "Llamp", "uninstall.exe"), ["/S"]);
    await until("files removed", () => !fs.existsSync(exe));
  });
} catch (e) {
  await page?.screenshot({ path: path.join(out, "failure.png") }).catch(() => {});
  try {
    desktop("failure-desktop.png");
  } catch {}
  console.error(`${e.stack}\n--- app output ---\n${log}`);
  app?.kill();
  process.exit(1);
}
process.exit(0);
