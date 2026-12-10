import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { player, library, media, AUDIO_EXTS, type Track, type Frame, type EqSettings, type PlayState } from "./api";
import { icons } from "./icons";
import { BAND_LABELS, BUILTIN_PRESETS, QUICK_SHAPES } from "./presets";
import { Visualizer, VIZ_MODES, type VizMode } from "./visualizer";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
}

type ViewKey = "all" | "history" | `pl:${string}`;
type Repeat = "off" | "all" | "one";

interface Persisted {
  playlists: Playlist[];
  view: ViewKey;
  queue: Track[];
  queueIndex: number;
  queueSource: ViewKey | null;
  shuffle: boolean;
  repeat: Repeat;
  volume: number;
  muted: boolean;
  eq: EqSettings & { preset: string };
  customPresets: Record<string, number[]>;
  history: Track[];
  vizMode: VizMode;
  vizOn: boolean;
  eqPanel: boolean;
  timeRemaining: boolean;
  uiVersion?: number;
}

const STORE_KEY = "llamp.state.v1";
const uid = () => Math.random().toString(36).slice(2, 10);

function defaults(): Persisted {
  const first: Playlist = { id: uid(), name: "My playlist", tracks: [] };
  return {
    playlists: [first],
    view: `pl:${first.id}`,
    queue: [],
    queueIndex: -1,
    queueSource: null,
    shuffle: false,
    repeat: "off",
    volume: 0.8,
    muted: false,
    eq: { enabled: true, preamp: 0, gains: [...BUILTIN_PRESETS.Flat], preset: "Flat" },
    customPresets: {},
    history: [],
    vizMode: "spectrum",
    vizOn: true,
    eqPanel: false,
    timeRemaining: false,
    uiVersion: 2,
  };
}

function loadState(): Persisted {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s: Persisted = { ...defaults(), ...JSON.parse(raw) };
      // v2: the equalizer starts hidden so the playlist is the focus.
      if ((s.uiVersion ?? 1) < 2) Object.assign(s, { eqPanel: false, uiVersion: 2 });
      return s;
    }
  } catch {
    /* fall through to defaults */
  }
  return defaults();
}

const st = loadState();
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(st)), 300);
}

// Live (not persisted) playback state
let playState: PlayState = "stopped";
let position = 0;
let duration = 0;
let seeking = false;
let search = "";
let selected = new Set<number>();
let anchor = -1;
let errorStreak = 0;
const shuffleBack: number[] = [];
const covers = new Map<string, string | null>();

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function fmt(sec?: number | null) {
  if (sec == null || !isFinite(sec)) return "--:--";
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

let toastTimer = 0;
function toast(msg: string) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 3200);
}

function setRangeFill(el: HTMLInputElement) {
  const pct = ((+el.value - +el.min) / (+el.max - +el.min)) * 100;
  el.style.setProperty("--fill", `${pct}%`);
}

async function getCover(path: string): Promise<string | null> {
  if (covers.has(path)) return covers.get(path)!;
  const c = await library.cover(path).catch(() => null);
  covers.set(path, c);
  return c;
}

// ---------------------------------------------------------------------------
// Views and queue
// ---------------------------------------------------------------------------

const playlistById = (id: string) => st.playlists.find((p) => p.id === id);
const viewPlaylist = (v: ViewKey = st.view) => (v.startsWith("pl:") ? playlistById(v.slice(3)) : undefined);

function viewTracks(v: ViewKey = st.view): Track[] {
  if (v === "history") return st.history;
  if (v === "all") {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const p of st.playlists) for (const t of p.tracks) if (!seen.has(t.path)) (seen.add(t.path), out.push(t));
    return out;
  }
  return viewPlaylist(v)?.tracks ?? [];
}

function viewName(v: ViewKey) {
  if (v === "all") return "All tracks";
  if (v === "history") return "Recently played";
  return viewPlaylist(v)?.name ?? "Playlist";
}

const current = (): Track | undefined => st.queue[st.queueIndex];

/** Keep the queue in step after the playlist it came from is edited. */
function resyncQueue(v: ViewKey) {
  if (st.queueSource !== v) return;
  const cur = current();
  st.queue = [...viewTracks(v)];
  st.queueIndex = cur ? st.queue.findIndex((t) => t.path === cur.path) : -1;
}

async function playFromView(v: ViewKey, index: number) {
  st.queue = [...viewTracks(v)];
  st.queueSource = v === "history" ? null : v;
  shuffleBack.length = 0;
  await playIndex(index);
}

async function playIndex(index: number, autoplay = true) {
  const t = st.queue[index];
  if (!t) return;
  st.queueIndex = index;
  position = 0;
  duration = t.duration ?? 0;
  await player.load(t.path, autoplay);
  media.setTrack(t).catch(() => {});
  st.history = [t, ...st.history.filter((h) => h.path !== t.path)].slice(0, 50);
  save();
  renderNowPlaying();
  renderRows();
  renderSide();
  renderNav();
}

function nextIndex(auto: boolean): number {
  const n = st.queue.length;
  if (!n) return -1;
  if (auto && st.repeat === "one") return st.queueIndex;
  if (st.shuffle && n > 1) {
    let i;
    do i = Math.floor(Math.random() * n);
    while (i === st.queueIndex);
    return i;
  }
  const i = st.queueIndex + 1;
  if (i < n) return i;
  return st.repeat === "all" || !auto ? 0 : -1;
}

async function next(auto = false) {
  const i = nextIndex(auto);
  if (i < 0) {
    await player.stop();
    return;
  }
  if (st.shuffle) shuffleBack.push(st.queueIndex);
  await playIndex(i);
}

async function prev() {
  if (position > 3) return player.seek(0);
  if (st.shuffle && shuffleBack.length) return playIndex(shuffleBack.pop()!);
  const n = st.queue.length;
  if (!n) return;
  await playIndex((st.queueIndex - 1 + n) % n);
}

async function playPause() {
  if (playState === "playing") return player.pause();
  if (current()) return playState === "stopped" ? playIndex(st.queueIndex) : player.play();
  const tracks = viewTracks();
  if (tracks.length) return playFromView(st.view, [...selected][0] ?? 0);
}

// ---------------------------------------------------------------------------
// Adding music
// ---------------------------------------------------------------------------

function targetPlaylist(): Playlist {
  let p = viewPlaylist();
  if (!p) {
    p = st.playlists[0] ?? { id: uid(), name: "My playlist", tracks: [] };
    if (!st.playlists.includes(p)) st.playlists.push(p);
    st.view = `pl:${p.id}`;
  }
  return p;
}

async function addPaths(paths: string[]) {
  if (!paths.length) return;
  const files = await library.scan(paths);
  if (!files.length) return toast("No supported audio files found");
  const pl = targetPlaylist();
  toast(`Adding ${files.length} track${files.length > 1 ? "s" : ""}…`);
  for (let i = 0; i < files.length; i += 40) {
    const metas = await library.readMeta(files.slice(i, i + 40));
    pl.tracks.push(...metas);
    resyncQueue(`pl:${pl.id}`);
    renderAll();
  }
  save();
}

async function addFilesDialog() {
  const res = await open({ multiple: true, filters: [{ name: "Audio", extensions: AUDIO_EXTS }] });
  if (res) await addPaths(Array.isArray(res) ? res : [res]);
}

async function addFolderDialog() {
  const res = await open({ directory: true, multiple: true });
  if (res) await addPaths(Array.isArray(res) ? res : [res]);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderNav() {
  const lib = $("nav-lib");
  const libItems: [ViewKey, string, string, number][] = [
    ["all", "All tracks", icons.music, viewTracks("all").length],
    ["history", "Recently played", icons.history, st.history.length],
  ];
  lib.innerHTML = libItems
    .map(([k, name, ico, n]) => `<button data-view="${k}" class="${st.view === k ? "active" : ""}">${ico}<span class="name">${name}</span><span class="count">${n || ""}</span></button>`)
    .join("");
  $("nav-playlists").innerHTML = st.playlists
    .map((p) => {
      const k = `pl:${p.id}`;
      const playing = st.queueSource === k && playState === "playing";
      return `<button data-view="${k}" class="${st.view === k ? "active" : ""}">${icons.list}<span class="name">${esc(p.name)}</span>${
        playing ? '<span class="playing-dot"></span>' : `<span class="count">${p.tracks.length || ""}</span>`
      }<span class="del" data-del="${p.id}" title="Delete playlist">✕</span></button>`;
    })
    .join("");
}

function filtered(): { t: Track; i: number }[] {
  const all = viewTracks().map((t, i) => ({ t, i }));
  if (!search) return all;
  const q = search.toLowerCase();
  return all.filter(({ t }) => `${t.title} ${t.artist ?? ""} ${t.album ?? ""}`.toLowerCase().includes(q));
}

function renderRows() {
  const rows = filtered();
  const cur = current();
  const isCurView = st.queueSource === st.view || (!st.queueSource && st.view === "history");
  $("track-rows").innerHTML = rows
    .map(({ t, i }) => {
      const playing = cur && t.path === cur.path && (isCurView || st.view === "all");
      const cls = ["row", playing ? "playing" : "", selected.has(i) ? "sel" : ""].join(" ");
      const num = playing ? icons.speaker : String(i + 1);
      return `<div class="${cls}" data-i="${i}" draggable="${!!viewPlaylist()}"><span class="n">${num}</span><span title="${esc(t.title)}">${esc(t.title)}</span><span>${esc(t.artist ?? "")}</span><span>${esc(t.album ?? "")}</span><span class="d">${fmt(t.duration)}</span></div>`;
    })
    .join("");
  const tracks = viewTracks();
  $("track-table").classList.toggle("is-empty", tracks.length === 0);
  const total = tracks.reduce((a, t) => a + (t.duration ?? 0), 0);
  $("pl-info").textContent = tracks.length ? `${tracks.length} track${tracks.length > 1 ? "s" : ""} · ${fmt(total)}` : "Empty";
  const name = $("pl-name");
  if (name.getAttribute("contenteditable") !== "true") name.textContent = viewName(st.view);
  name.title = viewPlaylist() ? "Double-click to rename" : "";
  const first = tracks[0];
  const art = $<HTMLImageElement>("pl-art");
  if (first) getCover(first.path).then((c) => (art.src = c ?? ""));
  else art.removeAttribute("src");
}

async function renderNowPlaying() {
  const t = current();
  $("np-title").textContent = t?.title ?? "Nothing playing";
  $("np-artist").textContent = t ? [t.artist, fmt(t.duration)].filter(Boolean).join(" · ") : "Drop music here to start";
  const tech = [t?.bitrate ? `${t.bitrate} kbps` : "", t?.sampleRate ? `${Math.round(t.sampleRate / 100) / 10} kHz` : ""].filter(Boolean).join("  ");
  $("np-tech").textContent = tech;
  $("np-big-title").textContent = t?.title ?? "—";
  $("np-big-artist").textContent = [t?.artist, t?.album].filter(Boolean).join(" · ");
  document.title = t ? `${t.title}${t.artist ? " – " + t.artist : ""} · Llamp` : "Llamp";
  const cover = t ? await getCover(t.path) : null;
  for (const id of ["np-art", "np-big-art"]) {
    const img = $<HTMLImageElement>(id);
    if (cover) img.src = cover;
    else img.removeAttribute("src");
  }
}

let rightTab: "next" | "history" = "next";
function renderSide() {
  const list = $("side-list");
  let items: { t: Track; action: string }[] = [];
  if (rightTab === "next") {
    items = st.queue.slice(st.queueIndex + 1, st.queueIndex + 40).map((t, k) => ({ t, action: `q:${st.queueIndex + 1 + k}` }));
    if (st.repeat === "all" && st.queueIndex >= 0 && items.length < 10)
      items.push(...st.queue.slice(0, Math.min(10, st.queueIndex)).map((t, k) => ({ t, action: `q:${k}` })));
  } else {
    items = st.history.map((t, k) => ({ t, action: `h:${k}` }));
  }
  if (!items.length) {
    list.innerHTML = `<div class="side-empty">${rightTab === "next" ? (st.shuffle ? "Shuffle is on: next track is a surprise." : "Nothing queued.") : "Nothing played yet."}</div>`;
    return;
  }
  list.innerHTML = items
    .map(
      ({ t, action }) =>
        `<div class="side-item" data-act="${action}"><div class="thumb" data-cover="${esc(t.path)}">♪</div><div class="t"><div>${esc(t.title)}</div><div>${esc(t.artist ?? "")}</div></div></div>`
    )
    .join("");
  // Load thumbnails lazily for the first few entries.
  list.querySelectorAll<HTMLElement>(".thumb").forEach((el, i) => {
    if (i > 14) return;
    getCover(el.dataset.cover!).then((c) => {
      if (c) el.innerHTML = `<img src="${c}" alt="">`;
    });
  });
}

function renderToggles() {
  $("btn-shuffle").classList.toggle("on", st.shuffle);
  const rep = $("btn-repeat");
  rep.classList.toggle("on", st.repeat !== "off");
  rep.innerHTML = icons.repeat + (st.repeat === "one" ? '<span class="badge">1</span>' : "");
  rep.title = `Repeat: ${st.repeat} (R)`;
  $("btn-mute").innerHTML = st.muted || st.volume === 0 ? icons.mute : icons.volume;
  $("toggle-eq").classList.toggle("on", st.eqPanel);
  $("btn-eq").classList.toggle("on", st.eqPanel);
  $("toggle-viz").classList.toggle("on", st.vizOn);
  $("eq-panel").classList.toggle("hidden", !st.eqPanel);
  document.querySelector(".viz-panel")!.classList.toggle("hidden", !st.vizOn);
  $("np-time").classList.toggle("remaining", st.timeRemaining && duration > 0);
}

function renderAll() {
  renderNav();
  renderRows();
  renderSide();
  renderToggles();
}

// ---------------------------------------------------------------------------
// Equalizer UI
// ---------------------------------------------------------------------------

interface VSlider {
  set(v: number): void;
}

function vslider(el: HTMLElement, value: number, onInput: (v: number) => void, label = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`): VSlider {
  const MIN = -12;
  const MAX = 12;
  el.innerHTML = '<div class="track"></div><div class="zero"></div><div class="fill"></div><div class="knob"></div><div class="tip"></div>';
  const fill = el.querySelector<HTMLElement>(".fill")!;
  const knob = el.querySelector<HTMLElement>(".knob")!;
  const tip = el.querySelector<HTMLElement>(".tip")!;
  let v = value;
  const draw = () => {
    const y = (1 - (v - MIN) / (MAX - MIN)) * 100;
    knob.style.top = `${y}%`;
    tip.style.top = `${y}%`;
    tip.textContent = label(v);
    fill.style.top = `${Math.min(y, 50)}%`;
    fill.style.height = `${Math.abs(y - 50)}%`;
  };
  const fromEvent = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    let nv = MAX - t * (MAX - MIN);
    if (Math.abs(nv) < 0.6) nv = 0; // snap to flat
    v = Math.round(nv * 2) / 2;
    draw();
    onInput(v);
  };
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    el.classList.add("drag");
    fromEvent(e);
  });
  el.addEventListener("pointermove", (e) => el.hasPointerCapture(e.pointerId) && fromEvent(e));
  el.addEventListener("pointerup", () => el.classList.remove("drag"));
  el.addEventListener("dblclick", () => {
    v = 0;
    draw();
    onInput(v);
  });
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    v = Math.min(MAX, Math.max(MIN, v + (e.deltaY < 0 ? 1 : -1)));
    draw();
    onInput(v);
  });
  draw();
  return {
    set(nv: number) {
      v = nv;
      draw();
    },
  };
}

let bandSliders: VSlider[] = [];
let preampSlider: VSlider;
let eqRaf = 0;

function pushEq() {
  cancelAnimationFrame(eqRaf);
  eqRaf = requestAnimationFrame(() => {
    const { enabled, preamp, gains } = st.eq;
    player.setEq({ enabled, preamp, gains });
    save();
  });
}

function renderPresetOptions() {
  const sel = $<HTMLSelectElement>("eq-preset");
  const opt = (n: string) => `<option value="${esc(n)}">${esc(n)}</option>`;
  const custom = Object.keys(st.customPresets);
  sel.innerHTML =
    `<option value="">Custom</option>` +
    `<optgroup label="Presets">${Object.keys(BUILTIN_PRESETS).map(opt).join("")}</optgroup>` +
    (custom.length ? `<optgroup label="Saved">${custom.map(opt).join("")}</optgroup>` : "");
  sel.value = st.eq.preset;
}

function applyGains(gains: number[], preset: string) {
  st.eq.gains = [...gains];
  st.eq.preset = preset;
  gains.forEach((g, i) => bandSliders[i].set(g));
  $<HTMLSelectElement>("eq-preset").value = preset;
  pushEq();
}

function setupEq() {
  $("eq-ico").innerHTML = icons.sliders;
  const bands = $("eq-bands");
  bands.innerHTML = BAND_LABELS.map((l) => `<div class="band"><div class="vslider"></div><label>${l}</label></div>`).join("");
  bandSliders = [...bands.querySelectorAll<HTMLElement>(".vslider")].map((el, i) =>
    vslider(el, st.eq.gains[i], (v) => {
      st.eq.gains[i] = v;
      st.eq.preset = "";
      $<HTMLSelectElement>("eq-preset").value = "";
      pushEq();
    })
  );
  preampSlider = vslider($("eq-preamp"), st.eq.preamp, (v) => {
    st.eq.preamp = v;
    pushEq();
  });
  void preampSlider;
  renderPresetOptions();
  $<HTMLSelectElement>("eq-preset").addEventListener("change", (e) => {
    const name = (e.target as HTMLSelectElement).value;
    const g = BUILTIN_PRESETS[name] ?? st.customPresets[name];
    if (g) applyGains(g, name);
  });
  $("eq-shapes").innerHTML = QUICK_SHAPES.map((s, i) => `<button data-shape="${i}" title="${s.title}">${icons[s.key as keyof typeof icons]}</button>`).join("");
  $("eq-shapes").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-shape]");
    if (b) applyGains(QUICK_SHAPES[+b.dataset.shape!].gains, "");
  });
  $("eq-save").addEventListener("click", () => {
    let n = 1;
    while (st.customPresets[`My preset ${n}`]) n++;
    const name = `My preset ${n}`;
    st.customPresets[name] = [...st.eq.gains];
    st.eq.preset = name;
    renderPresetOptions();
    save();
    toast(`Saved “${name}”`);
  });
  const onBtn = $("eq-on");
  const renderOn = () => {
    onBtn.classList.toggle("on", st.eq.enabled);
    onBtn.textContent = st.eq.enabled ? "On" : "Off";
    $("eq-panel").classList.toggle("off", !st.eq.enabled);
  };
  onBtn.addEventListener("click", () => {
    st.eq.enabled = !st.eq.enabled;
    renderOn();
    pushEq();
  });
  $("eq-reset").addEventListener("click", () => {
    st.eq.preamp = 0;
    preampSlider.set(0);
    applyGains(BUILTIN_PRESETS.Flat, "Flat");
  });
  renderOn();
  pushEq();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

const viz = new Visualizer($<HTMLCanvasElement>("viz"), $<HTMLCanvasElement>("miniviz"), $<HTMLCanvasElement>("halo"));
viz.mode = st.vizMode;
viz.enabled = st.vizOn;

function renderVizModes() {
  $("viz-modes").innerHTML = VIZ_MODES.map((m) => `<button data-mode="${m.id}" class="${viz.mode === m.id ? "active" : ""}">${m.label}</button>`).join("");
}

function applyVolume() {
  const v = st.muted ? 0 : st.volume;
  player.setVolume(v);
  media.setVolume(v).catch(() => {});
  const el = $<HTMLInputElement>("volume");
  el.value = String(Math.round(st.volume * 100));
  setRangeFill(el);
  renderToggles();
  save();
}

function onFrame(f: Frame) {
  const prevState = playState;
  playState = f.state;
  duration = f.duration ?? current()?.duration ?? 0;
  position = f.position;
  if (f.state === "playing") errorStreak = 0;
  const shown = st.timeRemaining && duration ? duration - position : position;
  $("np-time").textContent = fmt(shown);
  const seek = $<HTMLInputElement>("seek");
  if (!seeking) {
    seek.value = String(duration ? Math.round((position / duration) * 1000) : 0);
    setRangeFill(seek);
  }
  viz.push(f.spectrum, f.wave);
  if (prevState !== playState) {
    $("btn-play").innerHTML = playState === "playing" ? icons.pause : icons.play;
    renderNav();
    renderToggles();
  }
}

function selectRow(i: number, e: MouseEvent | KeyboardEvent) {
  if (e.shiftKey && anchor >= 0) {
    selected = new Set();
    const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
    for (let k = a; k <= b; k++) selected.add(k);
  } else if (e.ctrlKey || e.metaKey) {
    selected.has(i) ? selected.delete(i) : selected.add(i);
    anchor = i;
  } else {
    selected = new Set([i]);
    anchor = i;
  }
  // Update classes in place: rebuilding rows between the two clicks of a
  // double-click would swallow the dblclick event.
  $("track-rows").querySelectorAll<HTMLElement>(".row").forEach((r) => r.classList.toggle("sel", selected.has(+r.dataset.i!)));
}

function removeSelected() {
  if (!selected.size) return;
  if (st.view === "history") {
    st.history = st.history.filter((_, i) => !selected.has(i));
  } else {
    const pl = viewPlaylist();
    if (!pl) return toast("Remove tracks from a playlist view");
    pl.tracks = pl.tracks.filter((_, i) => !selected.has(i));
    resyncQueue(st.view);
  }
  selected.clear();
  save();
  renderAll();
}

function switchView(v: ViewKey) {
  st.view = v;
  selected.clear();
  anchor = -1;
  save();
  renderAll();
}

function startRename() {
  const pl = viewPlaylist();
  if (!pl) return;
  const h = $("pl-name");
  h.setAttribute("contenteditable", "true");
  h.focus();
  document.getSelection()?.selectAllChildren(h);
  const done = (commit: boolean) => {
    h.removeAttribute("contenteditable");
    if (commit) pl.name = h.textContent?.trim() || pl.name;
    h.textContent = pl.name;
    save();
    renderNav();
  };
  h.onkeydown = (e) => {
    if (e.key === "Enter") (e.preventDefault(), h.blur());
    if (e.key === "Escape") ((h.textContent = pl.name), h.blur());
  };
  h.onblur = () => done(true);
}

function wire() {
  $("btn-prev").innerHTML = icons.prev;
  $("btn-next").innerHTML = icons.next;
  $("btn-play").innerHTML = icons.play;
  $("btn-stop").innerHTML = icons.stop;
  $("btn-shuffle").innerHTML = icons.shuffle;
  $("search-ico").innerHTML = icons.search;

  $("btn-play").onclick = () => playPause();
  $("btn-prev").onclick = () => prev();
  $("btn-next").onclick = () => next();
  $("btn-stop").onclick = () => player.stop();
  $("btn-shuffle").onclick = () => {
    st.shuffle = !st.shuffle;
    save();
    renderToggles();
    renderSide();
  };
  $("btn-repeat").onclick = () => {
    st.repeat = st.repeat === "off" ? "all" : st.repeat === "all" ? "one" : "off";
    save();
    renderToggles();
    renderSide();
  };
  $("np-time").onclick = () => {
    st.timeRemaining = !st.timeRemaining;
    save();
    renderToggles();
  };

  const seek = $<HTMLInputElement>("seek");
  seek.addEventListener("input", () => {
    seeking = true;
    setRangeFill(seek);
    $("np-time").textContent = fmt((+seek.value / 1000) * duration);
  });
  seek.addEventListener("change", () => {
    if (duration) player.seek((+seek.value / 1000) * duration);
    setTimeout(() => (seeking = false), 150);
  });

  const vol = $<HTMLInputElement>("volume");
  vol.addEventListener("input", () => {
    st.volume = +vol.value / 100;
    st.muted = false;
    applyVolume();
  });
  $("volume").parentElement!.addEventListener("wheel", (e) => {
    e.preventDefault();
    st.volume = Math.min(1, Math.max(0, st.volume + (e.deltaY < 0 ? 0.05 : -0.05)));
    applyVolume();
  });
  $("btn-mute").onclick = () => {
    st.muted = !st.muted;
    applyVolume();
  };

  $<HTMLInputElement>("search").addEventListener("input", (e) => {
    search = (e.target as HTMLInputElement).value.trim();
    renderRows();
  });

  // Sidebar
  const navClick = (e: MouseEvent) => {
    const del = (e.target as HTMLElement).closest<HTMLElement>("[data-del]");
    if (del) {
      e.stopPropagation();
      const pl = playlistById(del.dataset.del!);
      if (!pl) return;
      if (pl.tracks.length && !del.classList.contains("confirm")) {
        del.classList.add("confirm");
        del.textContent = "Delete?";
        setTimeout(() => renderNav(), 2500);
        return;
      }
      st.playlists = st.playlists.filter((p) => p !== pl);
      if (!st.playlists.length) st.playlists.push({ id: uid(), name: "My playlist", tracks: [] });
      if (st.view === `pl:${pl.id}`) st.view = `pl:${st.playlists[0].id}`;
      if (st.queueSource === `pl:${pl.id}`) st.queueSource = null;
      save();
      renderAll();
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-view]");
    if (b) switchView(b.dataset.view as ViewKey);
  };
  $("nav-lib").addEventListener("click", navClick);
  $("nav-playlists").addEventListener("click", navClick);
  $("btn-new-pl").onclick = () => {
    const p: Playlist = { id: uid(), name: `Playlist ${st.playlists.length + 1}`, tracks: [] };
    st.playlists.push(p);
    switchView(`pl:${p.id}`);
    startRename();
  };
  $("btn-add-files").onclick = () => addFilesDialog();
  $("btn-add-folder").onclick = () => addFolderDialog();
  $("pl-name").addEventListener("dblclick", startRename);

  // Track table
  const rows = $("track-rows");
  rows.addEventListener("click", (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!r) return;
    if (e.detail === 2) playFromView(st.view, +r.dataset.i!);
    else if (e.detail === 1) selectRow(+r.dataset.i!, e);
  });
  // Drag to reorder inside a playlist.
  let dragFrom = -1;
  rows.addEventListener("dragstart", (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!r) return;
    dragFrom = +r.dataset.i!;
    e.dataTransfer!.effectAllowed = "move";
    e.dataTransfer!.setData("text/plain", String(dragFrom));
  });
  rows.addEventListener("dragover", (e) => {
    if (dragFrom < 0) return;
    e.preventDefault();
    rows.querySelectorAll(".drop-above").forEach((x) => x.classList.remove("drop-above"));
    (e.target as HTMLElement).closest(".row")?.classList.add("drop-above");
  });
  rows.addEventListener("drop", (e) => {
    e.preventDefault();
    const pl = viewPlaylist();
    const r = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!pl || dragFrom < 0) return;
    const ids = selected.has(dragFrom) ? [...selected].sort((a, b) => a - b) : [dragFrom];
    let to = r ? +r.dataset.i! : pl.tracks.length;
    const moving = ids.map((i) => pl.tracks[i]);
    to -= ids.filter((i) => i < to).length;
    pl.tracks = pl.tracks.filter((_, i) => !ids.includes(i));
    pl.tracks.splice(to, 0, ...moving);
    selected = new Set(moving.map((_, k) => to + k));
    dragFrom = -1;
    resyncQueue(st.view);
    save();
    renderAll();
  });
  rows.addEventListener("dragend", () => {
    dragFrom = -1;
    rows.querySelectorAll(".drop-above").forEach((x) => x.classList.remove("drop-above"));
  });

  // Right column
  $("right-tabs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]");
    if (!b) return;
    rightTab = b.dataset.tab as typeof rightTab;
    $("right-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    renderSide();
  });
  $("side-list").addEventListener("dblclick", (e) => {
    const it = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!it) return;
    const [kind, n] = it.dataset.act!.split(":");
    if (kind === "q") playIndex(+n);
    else playFromView("history", +n);
  });

  // Panels and visualizer modes
  const toggleEq = () => {
    st.eqPanel = !st.eqPanel;
    save();
    renderToggles();
  };
  $("toggle-eq").onclick = toggleEq;
  $("btn-eq").onclick = toggleEq;
  $("toggle-viz").onclick = () => {
    st.vizOn = !st.vizOn;
    viz.enabled = st.vizOn;
    save();
    renderToggles();
  };
  renderVizModes();
  $("viz-modes").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]");
    if (!b) return;
    viz.mode = st.vizMode = b.dataset.mode as VizMode;
    save();
    renderVizModes();
  });
  $("viz").addEventListener("dblclick", () => {
    const i = VIZ_MODES.findIndex((m) => m.id === viz.mode);
    viz.mode = st.vizMode = VIZ_MODES[(i + 1) % VIZ_MODES.length].id;
    save();
    renderVizModes();
  });

  // Classic keyboard shortcuts: Z X C V B.
  document.addEventListener("keydown", (e) => {
    const tgt = e.target as HTMLElement;
    if (tgt.matches("input[type=search], input[type=text], [contenteditable=true]")) {
      if (e.key === "Escape") tgt.blur();
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      selected = new Set(viewTracks().map((_, i) => i));
      return renderRows();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (e.ctrlKey && e.key.toLowerCase() === "o") (e.preventDefault(), addFilesDialog());
      return;
    }
    switch (e.key.toLowerCase()) {
      case "z": prev(); break;
      case "x": current() ? (playState === "paused" ? player.play() : playIndex(st.queueIndex)) : playPause(); break;
      case "c": case " ": e.preventDefault(); playState === "playing" ? player.pause() : playPause(); break;
      case "v": player.stop(); break;
      case "b": next(); break;
      case "s": $("btn-shuffle").click(); break;
      case "e": $("btn-eq").click(); break;
      case "r": $("btn-repeat").click(); break;
      case "l": addFilesDialog(); break;
      case "j": e.preventDefault(); $("search").focus(); break;
      case "arrowleft": player.seek(Math.max(0, position - 5)); break;
      case "arrowright": player.seek(position + 5); break;
      case "arrowup": e.preventDefault(); st.volume = Math.min(1, st.volume + 0.05); applyVolume(); break;
      case "arrowdown": e.preventDefault(); st.volume = Math.max(0, st.volume - 0.05); applyVolume(); break;
      case "delete": removeSelected(); break;
      case "enter": if (selected.size) playFromView(st.view, Math.min(...selected)); break;
    }
  });

  // Files dropped from the desktop.
  getCurrentWebview()
    .onDragDropEvent((ev) => {
      const tbl = $("track-table");
      if (ev.payload.type === "over" || ev.payload.type === "enter") tbl.classList.add("dragover");
      else tbl.classList.remove("dragover");
      if (ev.payload.type === "drop") addPaths(ev.payload.paths);
    })
    .catch(() => {});
}

async function main() {
  wire();
  setupEq();
  applyVolume();
  renderAll();
  await player.onFrame(onFrame);
  await player.onEnded(() => next(true));
  await player.onError((msg) => {
    toast(msg);
    errorStreak++;
    if (playState !== "paused" && errorStreak < Math.min(5, st.queue.length)) next(true);
  });
  // Media keys, desktop media widgets and MPRIS controllers.
  await media.onControl((c) => {
    switch (c.action) {
      case "play": playState === "paused" ? player.play() : playState === "stopped" ? playPause() : null; break;
      case "pause": player.pause(); break;
      case "toggle": playState === "playing" ? player.pause() : playPause(); break;
      case "next": next(); break;
      case "previous": prev(); break;
      case "stop": player.stop(); break;
      case "seekBy": player.seek(Math.max(0, position + c.seconds)); break;
      case "setPosition": player.seek(c.seconds); break;
      case "setVolume": st.volume = c.volume; st.muted = false; applyVolume(); break;
    }
  });
  // Files opened from the file manager or command line play straight away.
  const opened = await library.startupPaths().catch(() => []);
  if (opened.length) {
    const pl = targetPlaylist();
    const start = pl.tracks.length;
    await addPaths(opened);
    if (pl.tracks.length > start) return playFromView(`pl:${pl.id}`, start);
  }
  // Restore the last track without auto-playing.
  if (current()) {
    await player.load(current()!.path, false);
    media.setTrack(current()!).catch(() => {});
    renderNowPlaying();
  }
}

main();
