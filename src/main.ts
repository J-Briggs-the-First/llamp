import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { player, library, media, stateFile, playlists as plFiles, spotify, PLAYLIST_EXTS, AUDIO_EXTS, IMAGE_EXTS, type SpotifyPlaylist, type SpotifyStatus, type ImportProgress, type Track, type Frame, type EqSettings, type PlayState } from "./api";
import { icons } from "./icons";
import { BAND_LABELS, BUILTIN_PRESETS, QUICK_SHAPES } from "./presets";
import { Visualizer, VIZ_MODES, type VizMode } from "./visualizer";
import { relocate } from "./relocate";
import { baseName } from "./paths";
import { isWindows, setupPlatform } from "./platform";
import { ClassicSkin, classicDefaults, type ClassicConfig, type Command, type Heading, type Line } from "./classic/skin";
import { genericCover, trackFallback, setDefaultCover, type DefaultCover } from "./covers";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
  /** Set when the playlist was imported from Spotify, so re-importing updates it. */
  spotifyId?: string;
  /** Picture chosen for this playlist: a small square JPEG as a data URL. */
  cover?: string;
}

/** How a view's songs are split under headings. */
type GroupBy = "artist" | "album" | "letter";
interface Grouping {
  by: GroupBy;
  /** Whether groups start folded; `flipped` lists the ones that differ. */
  folded: boolean;
  flipped: string[];
}

type ViewKey = "all" | "history" | "albums" | "artists" | `pl:${string}` | `album:${string}` | `artist:${string}`;
type Accent = "orange" | "gold" | "teal" | "violet";
/** "classic" is the Throwback skin (src/classic). */
type Skin = "modern" | "classic";

interface Settings {
  skin: Skin;
  accent: Accent;
  seekStep: number;
  resume: boolean;
  showRight: boolean;
  miniMeter: boolean;
  /** Play songs that aren't on this computer through the Spotify app. */
  spotifyFill: boolean;
  /** Artwork for songs that have none. */
  cover: DefaultCover;
}
type Repeat = "off" | "all" | "one";

type ColKey = "n" | "title" | "artist" | "album" | "trackNo" | "duration" | "bitrate" | "sampleRate" | "format" | "file";
interface SortSpec {
  key: ColKey;
  dir: 1 | -1;
}

interface Persisted {
  playlists: Playlist[];
  /** Every track added with Add files / Add folder, whether or not it is in a playlist. */
  library: Track[];
  columns: ColKey[];
  /** Column positions, left to right; dragged by their titles. */
  colOrder: ColKey[];
  sort: SortSpec | null;
  /** Grouping per view; views not listed are plain lists. */
  grouping: Record<string, Grouping>;
  /** Left sidebar sections the person has folded away. */
  closedSections: string[];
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
  settings: Settings;
  leftCollapsed: boolean;
  classic: ClassicConfig;
}

const STORE_KEY = "llamp.state.v1";
const APP_VERSION = "0.8.0";
const uid = () => Math.random().toString(36).slice(2, 10);

function defaults(): Persisted {
  const first: Playlist = { id: uid(), name: "My playlist", tracks: [] };
  return {
    playlists: [first],
    library: [],
    columns: ["n", "title", "artist", "album", "duration"],
    colOrder: ["n", "artist", "title", "album", "trackNo", "duration", "bitrate", "sampleRate", "format", "file"],
    sort: null,
    grouping: {},
    closedSections: [],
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
    leftCollapsed: false,
    classic: classicDefaults(),
    settings: { skin: "modern", accent: "orange", seekStep: 5, resume: true, showRight: true, miniMeter: true, spotifyFill: true, cover: "navy" },
  };
}

function loadState(): Persisted {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const d = defaults();
      const s: Persisted = { ...d, ...JSON.parse(raw) };
      s.settings = { ...d.settings, ...(s.settings ?? {}) };
      s.classic = { ...d.classic, ...(s.classic ?? {}) };
      if (!Array.isArray(s.closedSections)) s.closedSections = [];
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
const HEAVY = ["playlists", "library", "history", "queue"] as const;
let saveTimer = 0;
let libGen = 0;
let lastHeavy = "";
/** Light settings go to browser storage; the (possibly huge) library goes to a file. */
function flush() {
  const light: Record<string, unknown> = { ...st };
  for (const k of HEAVY) delete light[k];
  light.queueIndex = st.queueIndex;
  localStorage.setItem(STORE_KEY, JSON.stringify(light));
  const heavy = JSON.stringify({ playlists: st.playlists, library: st.library, history: st.history, queue: st.queue });
  if (heavy !== lastHeavy) {
    lastHeavy = heavy;
    stateFile.save(heavy).catch((e) => console.error("save failed", e));
  }
}
function save() {
  libGen++;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 700);
}
window.addEventListener("beforeunload", flush);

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
  if (classic.active) return classic.notify(msg);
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

/** Sets an <img> to a track's artwork, falling back to a generated cover. */
/** Local art from the file; Spotify songs use the album art address that came with them. */
const coverSrc = (t: Track, fb: string) => (isRemote(t) || (t.missing && t.image) ? (t.image ?? fb) : library.coverUrl(t.path));
function setCover(img: HTMLImageElement, t: Track | undefined, fallback?: string) {
  const fb = fallback ?? (t ? trackFallback(t) : "");
  img.dataset.fb = fb;
  const src = t ? coverSrc(t, fb) : fb;
  if (img.getAttribute("src") !== src) img.src = src;
}
const coverImg = (t: Track, fb = trackFallback(t), cls = "") =>
  `<img class="${cls}" loading="lazy" decoding="async" src="${esc(coverSrc(t, fb))}" data-fb="${fb}" alt="">`;
// Any cover that fails to load swaps to its generated stand-in.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target as HTMLImageElement;
    if (img?.tagName === "IMG" && img.dataset.fb && img.getAttribute("src") !== img.dataset.fb) img.src = img.dataset.fb;
  },
  true
);

// ---------------------------------------------------------------------------
// Views and queue
// ---------------------------------------------------------------------------

const playlistById = (id: string) => st.playlists.find((p) => p.id === id);
const viewPlaylist = (v: ViewKey = st.view) => (v.startsWith("pl:") ? playlistById(v.slice(3)) : undefined);

const memo: { gen: number; all: Track[]; album?: Group[]; artist?: Group[] } = { gen: -1, all: [] };
function allTracks(): Track[] {
  if (memo.gen === libGen) return memo.all;
  const seen = new Set<string>();
  const out: Track[] = [];
  const add = (t: Track) => !seen.has(t.path) && (seen.add(t.path), out.push(t));
  for (const t of st.library) if (!unavailable(t)) add(t);
  for (const p of st.playlists) for (const t of p.tracks) if (!unavailable(t)) add(t);
  // Library songs whose files have moved stay listed (greyed out) after the ones that play.
  for (const t of st.library) if (t.missing && !isRemote(t)) add(t);
  memo.gen = libGen;
  memo.all = out;
  memo.album = memo.artist = undefined;
  return out;
}

interface Group {
  key: string;
  name: string;
  sub: string;
  tracks: Track[];
}

const UNKNOWN_ALBUM = "Unknown album";
const UNKNOWN_ARTIST = "Unknown artist";

function groups(kind: "album" | "artist"): Group[] {
  const all = allTracks();
  const cached = memo[kind];
  if (cached) return cached;
  const map = new Map<string, Group>();
  for (const t of all) {
    const name = (kind === "album" ? t.album : t.artist)?.trim() || (kind === "album" ? UNKNOWN_ALBUM : UNKNOWN_ARTIST);
    const key = name.toLowerCase();
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, name, sub: "", tracks: [] }));
    g.tracks.push(t);
  }
  const out = [...map.values()];
  for (const g of out) {
    if (kind === "album") {
      g.tracks.sort((a, b) => (a.trackNo ?? 999) - (b.trackNo ?? 999) || a.path.localeCompare(b.path));
      g.sub = g.tracks.find((t) => t.artist)?.artist ?? UNKNOWN_ARTIST;
    } else {
      const albums = new Set(g.tracks.map((t) => t.album).filter(Boolean));
      g.sub = `${albums.size || 1} album${albums.size > 1 ? "s" : ""} · ${g.tracks.length} track${g.tracks.length > 1 ? "s" : ""}`;
      g.tracks.sort((a, b) => (a.album ?? "").localeCompare(b.album ?? "") || (a.trackNo ?? 999) - (b.trackNo ?? 999));
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  memo[kind] = out;
  return out;
}

const groupFor = (v: ViewKey) => {
  const [kind, key] = v.split(/:(.*)/s) as ["album" | "artist", string];
  return groups(kind).find((g) => g.key === key);
};
const isGridView = (v: ViewKey = st.view) => v === "albums" || v === "artists";
const isGroupView = (v: ViewKey = st.view) => v.startsWith("album:") || v.startsWith("artist:");

function viewTracks(v: ViewKey = st.view): Track[] {
  if (v === "history") return st.history;
  if (v === "all") return allTracks();
  if (isGridView(v)) return [];
  if (isGroupView(v)) return groupFor(v)?.tracks ?? [];
  return viewPlaylist(v)?.tracks ?? [];
}

function viewName(v: ViewKey) {
  if (v === "all") return "All tracks";
  if (v === "history") return "Recently played";
  if (v === "albums") return "Albums";
  if (v === "artists") return "Artists";
  if (isGroupView(v)) return groupFor(v)?.name ?? "";
  return viewPlaylist(v)?.name ?? "Playlist";
}

const current = (): Track | undefined => st.queue[st.queueIndex];

// ---------------------------------------------------------------------------
// Columns and sorting
// ---------------------------------------------------------------------------

interface ColDef {
  label: string;
  width: string;
  right?: boolean;
  value?: (t: Track) => string | number | null | undefined;
  cell: (t: Track, i: number) => string;
}
const COLS: Record<ColKey, ColDef> = {
  n: { label: "#", width: "44px", cell: (_t, i) => String(i + 1) },
  title: { label: "Title", width: "minmax(0, 2.2fr)", value: (t) => t.title, cell: (t) => `${esc(t.title)}${isRemote(t) ? '<span class="badge-sp">Spotify</span>' : ""}` },
  artist: { label: "Artist", width: "minmax(0, 1.3fr)", value: (t) => t.artist, cell: (t) => esc(t.artist ?? "") },
  album: { label: "Album", width: "minmax(0, 1.3fr)", value: (t) => t.album, cell: (t) => esc(t.album ?? "") },
  trackNo: { label: "Track", width: "58px", right: true, value: (t) => t.trackNo, cell: (t) => (t.trackNo ? String(t.trackNo) : "") },
  duration: { label: "Time", width: "72px", right: true, value: (t) => t.duration, cell: (t) => fmt(t.duration) },
  bitrate: { label: "Bitrate", width: "86px", right: true, value: (t) => t.bitrate, cell: (t) => (t.bitrate ? `${t.bitrate} kbps` : "") },
  sampleRate: { label: "Sample rate", width: "96px", right: true, value: (t) => t.sampleRate, cell: (t) => (t.sampleRate ? `${Math.round(t.sampleRate / 100) / 10} kHz` : "") },
  format: { label: "Format", width: "70px", value: (t) => t.format ?? (isRemote(t) ? "Spotify" : t.path.split(".").pop()?.toUpperCase()), cell: (t) => esc(t.format ?? (isRemote(t) ? "Spotify" : t.path.split(".").pop()?.toUpperCase() ?? "")) },
  file: { label: "File", width: "minmax(0, 1.6fr)", value: (t) => baseName(t.path), cell: (t) => esc(isRemote(t) ? t.path : baseName(t.path)) },
};
const COL_ORDER: ColKey[] = ["n", "artist", "title", "album", "trackNo", "duration", "bitrate", "sampleRate", "format", "file"];
/** The saved order, with any column it doesn't know yet added at the end. */
function colOrder(): ColKey[] {
  const known = (st.colOrder ?? []).filter((k) => k in COLS);
  return [...known, ...COL_ORDER.filter((k) => !known.includes(k))];
}
const visibleCols = () => colOrder().filter((k) => k === "n" || k === "title" || st.columns.includes(k));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The view's tracks with their original positions, grouped and in the chosen sort order (no search filter). */
function ordered(v: ViewKey = st.view): { t: Track; i: number }[] {
  const list = viewTracks(v).map((t, i) => ({ t, i }));
  return inGroups(sorted(list), v);
}
function sorted(list: { t: Track; i: number }[]) {
  const sort = st.sort;
  if (!sort || sort.key === "n") return list;
  const get = COLS[sort.key].value!;
  return list.sort((a, b) => {
    const x = get(a.t);
    const y = get(b.t);
    if (x == null || x === "") return y == null || y === "" ? a.i - b.i : 1;
    if (y == null || y === "") return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
    return c * sort.dir || a.i - b.i;
  });
}

// --- Grouping: songs under artist, album or A to Z headings ----------------

const GROUP_LABELS: Record<GroupBy, string> = { artist: "Artist", album: "Album", letter: "A to Z" };
const canGroup = (v: ViewKey = st.view) => v === "all" || !!viewPlaylist(v);
const groupingOf = (v: ViewKey = st.view): Grouping | undefined => (canGroup(v) ? st.grouping[v] : undefined);
/** Songs can be dragged into place only while the list shows the playlist's own order. */
const canReorder = () => !!viewPlaylist() && !st.sort && !search && !groupingOf();

/** The heading a song goes under. */
function groupName(t: Track, by: GroupBy): string {
  if (by === "artist") return t.artist?.trim() || UNKNOWN_ARTIST;
  if (by === "album") return t.album?.trim() || UNKNOWN_ALBUM;
  const c = (t.artist?.trim() || t.title).normalize("NFD").charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : /\d/.test(c) ? "0–9" : "Other";
}
const groupKey = (name: string) => name.toLowerCase();
const LAST_GROUPS = new Set([UNKNOWN_ARTIST, UNKNOWN_ALBUM, "Other"].map(groupKey));

/** Brings each group's songs together, headings in alphabetical order; keeps the order inside a group. */
function inGroups(list: { t: Track; i: number }[], v: ViewKey) {
  const by = groupingOf(v)?.by;
  if (!by) return list;
  const map = new Map<string, typeof list>();
  for (const x of list) {
    const k = groupKey(groupName(x.t, by));
    const g = map.get(k);
    g ? g.push(x) : map.set(k, [x]);
  }
  // The library has no order of its own, so albums there play in track order.
  if (by === "album" && v === "all" && !st.sort) for (const g of map.values()) g.sort((a, b) => (a.t.trackNo ?? 999) - (b.t.trackNo ?? 999));
  return [...map].sort(([a], [b]) => Number(LAST_GROUPS.has(a)) - Number(LAST_GROUPS.has(b)) || collator.compare(a, b)).flatMap(([, g]) => g);
}

function setGrouping(by: GroupBy | null) {
  if (by) st.grouping[st.view] = { by, folded: false, flipped: [] };
  else delete st.grouping[st.view];
  selected.clear();
  resyncQueue(st.view);
  $("track-scroll").scrollTop = 0;
  save();
  renderRows();
  renderSide();
}
function toggleGroup(key: string) {
  const g = groupingOf();
  if (!g) return;
  g.flipped = g.flipped.includes(key) ? g.flipped.filter((k) => k !== key) : [...g.flipped, key];
  save();
  renderRows();
}
function foldAll(folded: boolean) {
  const g = groupingOf();
  if (!g) return;
  Object.assign(g, { folded, flipped: [] });
  $("track-scroll").scrollTop = 0;
  save();
  renderRows();
}

/** Keep the queue in step after the playlist it came from is edited. */
function resyncQueue(v: ViewKey) {
  if (st.queueSource !== v) return;
  const cur = current();
  st.queue = ordered(v).map((x) => x.t);
  st.queueIndex = cur ? st.queue.findIndex((t) => t.path === cur.path) : -1;
}

/** Plays from a view in its displayed (sorted) order; `index` is the track's position in the view. */
async function playFromView(v: ViewKey, index: number) {
  const list = ordered(v);
  st.queue = list.map((x) => x.t);
  st.queueSource = v === "history" ? null : v;
  shuffleBack.length = 0;
  await playIndex(Math.max(0, list.findIndex((x) => x.i === index)));
}

function isRemote(t?: Track) {
  return !!t && (t.source === "spotify" || t.path.startsWith("spotify:"));
}
/** Greyed-out entries: Spotify-only songs and playlist songs not found on this computer. */
function unavailable(t?: Track) {
  return !!t && (!!t.missing || isRemote(t));
}

/** Songs with no local file can still play when Spotify is connected with playback permission. */
const spotifyReady = () => !!spStatus?.canPlay && st.settings.spotifyFill;
const playable = (t?: Track) => !!t && (!unavailable(t) || spotifyReady());
const spotifyUriOf = (t: Track) => t.spotifyUri ?? (isRemote(t) ? t.path : undefined);

/** Finds a missing song on Spotify: same artist and title, and about the same length. */
async function findOnSpotify(t: Track): Promise<string | undefined> {
  const g = t.artist ? t : guessFromName(t.path);
  if (!g.artist || !g.title) return;
  const want = matchKey(g.artist, g.title);
  const hits = (await spotify.search(g.title, g.artist)).filter(
    (h) => matchKey(h.artist, h.title) === want && (!t.duration || !h.duration || Math.abs(t.duration - h.duration) <= 10)
  );
  const album = normText(t.album);
  const hit = hits.find((h) => album && normText(h.album) === album) ?? hits[0];
  if (!hit) return;
  // Remember it on every copy of this entry, so it is only looked up once.
  for (const list of [st.library, st.queue, st.history, ...st.playlists.map((p) => p.tracks)])
    for (const x of list) if (x.missing && x.path === t.path) (x.spotifyUri = hit.uri), (x.image = hit.image);
  t.spotifyUri = hit.uri;
  t.image = hit.image;
  save();
  return hit.uri;
}

let playSeq = 0;
let spDevice = "";

/** `skipOn`: moving through the queue by itself, so step over a song that can't be found. */
async function playIndex(index: number, autoplay = true, skipOn = false) {
  const t = st.queue[index];
  if (!t) return;
  const seq = ++playSeq;
  let uri: string | undefined;
  if (unavailable(t)) {
    uri = spotifyUriOf(t);
    if (!spotifyReady()) {
      if (!uri) return toast(`“${t.title}” isn’t on this computer. Right-click it to locate the file.`);
      // No permission to control playback: hand the song to the Spotify app.
      spotify.open(uri).catch((e) => toast(String(e)));
      return toast(
        spStatus?.connected && !spStatus.canPlay
          ? "Opened in Spotify. To play it from Llamp, reconnect in Settings › Spotify."
          : `“${t.title}” isn’t on this computer, so it opened in Spotify.`
      );
    }
    if (!uri) {
      let failed = "";
      uri = await findOnSpotify(t).catch((e) => ((failed = String(e)), undefined));
      if (seq !== playSeq) return; // another song was chosen meanwhile
      if (!uri) {
        toast(failed || `“${t.title}” isn’t on this computer or on Spotify.`);
        if (skipOn && !failed && ++errorStreak < Math.min(5, st.queue.length)) {
          st.queueIndex = index;
          return next(true);
        }
        return;
      }
    }
  }
  st.queueIndex = index;
  position = 0;
  duration = t.duration ?? 0;
  if (uri) await player.loadSpotify(uri, t.title, t.duration ?? null, autoplay);
  else await player.load(t.path, autoplay);
  if (seq !== playSeq) return;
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
    let guard = 0;
    do i = Math.floor(Math.random() * n);
    while ((i === st.queueIndex || !playable(st.queue[i])) && ++guard < 200);
    return i;
  }
  // Step over songs that can't play when moving through the queue.
  for (let k = 1; k <= n; k++) {
    const i = st.queueIndex + k;
    if (i >= n && st.repeat !== "all" && auto) return -1;
    const j = i % n;
    if (playable(st.queue[j])) return j;
  }
  return -1;
}

async function next(auto = false) {
  const i = nextIndex(auto);
  if (i < 0) {
    await player.stop();
    return;
  }
  if (st.shuffle) shuffleBack.push(st.queueIndex);
  await playIndex(i, true, true);
}

async function prev() {
  if (position > 3) return player.seek(0);
  if (st.shuffle && shuffleBack.length) return playIndex(shuffleBack.pop()!);
  const n = st.queue.length;
  if (!n) return;
  for (let k = 1; k <= n; k++) {
    const i = (((st.queueIndex - k) % n) + n) % n;
    if (playable(st.queue[i])) return playIndex(i);
  }
}

/** The classic Play button: resumes when paused, otherwise starts the song again. */
function playOrRestart() {
  return current() ? (playState === "paused" ? player.play() : playIndex(st.queueIndex)) : playPause();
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

const isPlaylistFile = (p: string) => PLAYLIST_EXTS.includes(p.split(".").pop()?.toLowerCase() ?? "");

// --- Progress modal for large imports -------------------------------------

const imp = { active: false, cancelled: false, start: 0, shown: false, timer: 0, tick: 0, last: { phase: "scanning", done: 0, total: 0 } as ImportProgress };

function importOpen() {
  Object.assign(imp, { active: true, cancelled: false, start: performance.now(), shown: false });
  // Only show the dialog when the import takes noticeable time.
  imp.timer = window.setTimeout(() => {
    if (!imp.active) return;
    imp.shown = true;
    $("import-modal").hidden = false;
  }, 350);
  // Keep the clock moving even between progress reports.
  imp.tick = window.setInterval(() => importUpdate(imp.last), 500);
  importUpdate({ phase: "scanning", done: 0, total: 0 });
}

function importClose() {
  imp.active = false;
  clearTimeout(imp.timer);
  clearInterval(imp.tick);
  $("import-modal").hidden = true;
}

const nf = new Intl.NumberFormat();
function mins(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${String(s % 60).padStart(2, "0")} s`;
}

function importUpdate(p: ImportProgress) {
  if (!imp.active) return;
  imp.last = p;
  const bar = $("imp-bar");
  const elapsed = performance.now() - imp.start;
  if (p.phase === "scanning") {
    $("imp-phase").textContent = "Finding music files…";
    bar.parentElement!.classList.add("indeterminate");
    bar.style.width = "";
    $("imp-count").textContent = `${nf.format(p.done)} songs found`;
    $("imp-pct").textContent = "";
    $("imp-time").textContent = `Elapsed ${mins(elapsed)}`;
    return;
  }
  const pct = p.total ? Math.floor((p.done / p.total) * 100) : 100;
  $("imp-phase").textContent = p.total && p.done >= p.total ? "Checking for duplicates and saving…" : "Reading song details…";
  bar.parentElement!.classList.remove("indeterminate");
  bar.style.width = `${pct}%`;
  $("imp-count").textContent = `${nf.format(p.done)} of ${nf.format(p.total)} songs added`;
  $("imp-pct").textContent = `${pct}%`;
  const rate = p.done / Math.max(elapsed, 1);
  const left = rate > 0 ? (p.total - p.done) / rate : 0;
  $("imp-time").textContent = `Elapsed ${mins(elapsed)}${p.done > 20 && p.done < p.total ? ` · ${left < 60_000 ? "less than a minute" : `about ${Math.ceil(left / 60_000)} min`} left` : ""}`;
}

// --- Duplicates ------------------------------------------------------------

const normText = (s?: string | null) =>
  (s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Same artist, title and album (ignoring case and punctuation) and lengths within 2 seconds. */
const dupKey = (t: Track) => `${normText(t.artist)}|${normText(t.title)}|${normText(t.album)}`;
const sameLength = (a: Track, b: Track) => !a.duration || !b.duration || Math.abs(a.duration - b.duration) <= 2;
const LOSSLESS = ["FLAC", "WAV", "AIFF", "AIF", "ALAC", "APE", "WV"];
function quality(t: Track) {
  const fmt = (t.format ?? t.path.split(".").pop() ?? "").toUpperCase();
  return (LOSSLESS.includes(fmt) ? 100_000 : 0) + (t.bitrate ?? 0) * 10 + (t.sampleRate ?? 0) / 1000;
}

/** For each set of duplicates keeps the best-quality copy. Returns removed path → kept track. */
function findDuplicates(tracks: Track[]): Map<string, Track> {
  const groups = new Map<string, Track[]>();
  for (const t of tracks) {
    if (unavailable(t)) continue;
    const k = dupKey(t);
    const g = groups.get(k);
    g ? g.push(t) : groups.set(k, [t]);
  }
  const removed = new Map<string, Track>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => quality(b) - quality(a));
    const kept: Track[] = [];
    for (const t of g) {
      const twin = kept.find((k) => sameLength(k, t));
      if (twin) removed.set(t.path, twin);
      else kept.push(t);
    }
  }
  return removed;
}

/** Collapses each playlist (and queue, history) onto the kept copies, one entry per song. */
function applyDuplicateRemoval(removed: Map<string, Track>, scope?: Playlist) {
  const fix = (list: Track[]) => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of list) {
      const keep = removed.get(t.path);
      const u = keep ? { ...keep, spotifyUri: t.spotifyUri ?? keep.spotifyUri } : t;
      const id = unavailable(u) ? `${u.path}#${out.length}` : u.path;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(u);
    }
    return out;
  };
  if (scope) {
    const before = scope.tracks.length;
    scope.tracks = fix(scope.tracks);
    return before - scope.tracks.length;
  }
  const before = allTracks().length;
  st.library = fix(st.library);
  for (const p of st.playlists) p.tracks = fix(p.tracks);
  const cur = current();
  st.history = fix(st.history);
  st.queue = fix(st.queue);
  st.queueIndex = cur ? st.queue.findIndex((t) => t.path === (removed.get(cur.path) ?? cur).path) : -1;
  libGen++;
  return before - allTracks().length;
}

async function removeDuplicates(wholeLibrary = false) {
  const pl = wholeLibrary ? undefined : viewPlaylist();
  const pool = pl ? pl.tracks : allTracks();
  const removed = findDuplicates(pool);
  // Inside a playlist the same file listed twice also counts.
  const repeats = pl ? pl.tracks.filter((t, i) => !unavailable(t) && pl.tracks.findIndex((x) => x.path === t.path) !== i).length : 0;
  const n = removed.size + repeats;
  if (!n) return toast(pl ? "No duplicates in this playlist" : "No duplicates in your library");
  const where = pl ? `“${esc(pl.name)}”` : "your library";
  const ok = await ask(
    `Remove ${nf.format(n)} duplicate${n === 1 ? "" : "s"}?`,
    `Llamp keeps the best-quality copy of each song (lossless first, then the highest bitrate) and removes the other copies from ${where}${pl ? "" : " and your playlists"}. <b>Files on your disk are not deleted.</b>`,
    "Remove duplicates"
  );
  if (!ok) return;
  const gone = applyDuplicateRemoval(removed, pl);
  if (pl) resyncQueue(`pl:${pl.id}`);
  selected.clear();
  save();
  renderAll();
  toast(`Removed ${nf.format(gone || n)} duplicate${(gone || n) === 1 ? "" : "s"}`);
}

function ask(title: string, html: string, okLabel = "OK"): Promise<boolean> {
  $("ask-title").textContent = title;
  $("ask-body").innerHTML = html;
  $("ask-yes").textContent = okLabel;
  $("ask-modal").hidden = false;
  return new Promise((done) => {
    const finish = (v: boolean) => {
      $("ask-modal").hidden = true;
      $("ask-yes").onclick = $("ask-no").onclick = null;
      done(v);
    };
    $("ask-yes").onclick = () => finish(true);
    $("ask-no").onclick = () => finish(false);
  });
}

// --- Greyed-out playlist songs -------------------------------------------------

/** Guess artist and title from a file name like "03 - Artist - Title.mp3". */
function guessFromName(path: string): { artist?: string; title: string } {
  const stem = baseName(path).replace(/\.[^.]+$/, "").replace(/^\d{1,3}[\s._-]+/, "");
  const parts = stem.split(" - ");
  return parts.length > 1 ? { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() } : { title: stem.trim() };
}

/** Swaps greyed-out playlist entries for local songs that now match them. Returns how many were found. */
function rematchMissing(only?: Playlist): number {
  const local = allTracks().filter((t) => !unavailable(t));
  const byPath = new Map(local.map((t) => [t.path, t]));
  // File names only count when exactly one song in the library has that name ("01.mp3" doesn't).
  const byName = new Map<string, Track | null>();
  const byKey = new Map<string, Track>();
  for (const t of local) {
    const nm = baseName(t.path).toLowerCase();
    byName.set(nm, byName.has(nm) ? null : t);
    const k = matchKey(t.artist, t.title);
    const prev = byKey.get(k);
    if (!prev || quality(t) > quality(prev)) byKey.set(k, t);
  }
  let fixed = 0;
  const libList = { id: "", name: "", tracks: st.library } as Playlist;
  for (const p of only ? [only] : [libList, ...st.playlists]) {
    let changed = false;
    p.tracks = p.tracks.map((t) => {
      if (!unavailable(t)) return t;
      let hit: Track | undefined;
      if (!isRemote(t)) hit = byPath.get(t.path);
      // Artist and title first; the playlist usually records them.
      if (!hit && t.title && t.artist) hit = byKey.get(matchKey(t.artist, t.title));
      if (!hit && !isRemote(t)) {
        const named = byName.get(baseName(t.path).toLowerCase());
        if (named && (!t.artist || normText(named.title) === normText(t.title))) hit = named;
      }
      if (!hit && !isRemote(t)) {
        const g = guessFromName(t.path);
        if (g.artist) hit = byKey.get(matchKey(g.artist, g.title));
      }
      if (!hit) return t;
      fixed++;
      changed = true;
      return { ...hit, spotifyUri: t.spotifyUri };
    });
    if (changed && p !== libList) resyncQueue(`pl:${p.id}`);
  }
  if (libList.tracks !== st.library) {
    // A found library song may now sit next to its new copy: keep one entry per file.
    const seen = new Set<string>();
    st.library = libList.tracks.filter((t) => !seen.has(t.path) && !!seen.add(t.path));
  }
  if (fixed) libGen++;
  return fixed;
}

/** Missing songs on this computer (not Spotify-only ones), across the library and every playlist. */
function missingLocal(): Track[] {
  const out: Track[] = [];
  for (const list of [st.library, ...st.playlists.map((p) => p.tracks)]) for (const t of list) if (t.missing && !isRemote(t)) out.push(t);
  return out;
}

/** Find greyed-out songs: first in the library, then in a folder the person picks. */
async function findMissing() {
  const pl = viewPlaylist();
  const countLeft = () => new Set((pl ? pl.tracks.filter(unavailable) : missingLocal()).map((t) => t.path)).size;
  let fixed = rematchMissing();
  let moved = 0;
  const left = countLeft();
  if (left) {
    const ok = await ask(
      `${nf.format(left)} song${left === 1 ? " is" : "s are"} missing`,
      `${fixed ? `Found ${nf.format(fixed)} in your library. ` : ""}Choose the folder where your music is now. Llamp works out where each song went, even if the whole collection moved to another folder or drive, then matches the rest by artist and title. The folder’s music is added to your library.`,
      "Choose folder…"
    );
    const res = ok ? await openDialog({ directory: true, multiple: true }) : null;
    if (res) {
      // Adding the folder relocates moved files and matches the rest by artist and title.
      const before = countLeft();
      await addPaths(Array.isArray(res) ? res : [res], false);
      moved = lastRelocated;
      fixed += Math.max(0, before - countLeft());
    }
  }
  save();
  renderAll();
  const still = countLeft();
  const total = Math.max(fixed, moved);
  toast(
    total
      ? `Found ${nf.format(total)} song${total === 1 ? "" : "s"}${moved ? ` (${nf.format(moved)} by folder)` : ""}${still ? `, ${nf.format(still)} still missing` : ""}`
      : still
        ? "No matches found"
        : "Nothing is missing"
  );
}

/** Checks that library and playlist files still exist; ones that don't are greyed out. */
async function checkGone() {
  const paths = new Set<string>();
  for (const list of [st.library, ...st.playlists.map((p) => p.tracks)]) for (const t of list) if (!unavailable(t)) paths.add(t.path);
  if (!paths.size) return;
  const gone = new Set(await library.gone([...paths]).catch(() => [] as string[]));
  if (!gone.size) return;
  for (const list of [st.library, ...st.playlists.map((p) => p.tracks)]) for (const t of list) if (gone.has(t.path)) t.missing = true;
  libGen++;
  save();
  renderAll();
  toast(`${nf.format(gone.size)} song${gone.size === 1 ? " has" : "s have"} moved or can’t be found. Use Find missing to show Llamp where they are now.`);
}

/** Points one greyed-out entry (or any entry) at a file the person picks. */
async function locateTrack(old: Track) {
  const res = await openDialog({ multiple: false, filters: [{ name: "Audio", extensions: AUDIO_EXTS }] });
  if (!res || Array.isArray(res)) return;
  const [meta] = await library.readMeta([res]);
  if (!meta) return toast("Couldn’t read that file");
  // Every entry for that song (library and playlists) now points at the file.
  const same = (t: Track) => t === old || (t.path === old.path && t.missing === old.missing);
  for (const p of st.playlists) {
    if (!p.tracks.some(same)) continue;
    p.tracks = p.tracks.map((t) => (same(t) ? { ...meta, spotifyUri: t.spotifyUri } : t));
    resyncQueue(`pl:${p.id}`);
  }
  st.library = st.library.filter((t) => !same(t) && t.path !== meta.path);
  st.library.push(meta);
  libGen++;
  save();
  renderAll();
  toast(`Linked “${old?.title ?? meta.title}” to ${baseName(meta.path)}`);
}

let lastRelocated = 0;
async function addPaths(paths: string[], toPlaylist = true) {
  lastRelocated = 0;
  const lists = paths.filter(isPlaylistFile);
  paths = paths.filter((p) => !isPlaylistFile(p));
  for (const l of lists) await importPlaylistFile(l);
  if (!paths.length) return;
  importOpen();
  try {
    const files = await library.scanBulk(paths);
    if (imp.cancelled) return toast("Adding music cancelled");
    if (!files.length) return toast("No supported audio files found");
    // Songs that went missing because their folder moved: find them among these files.
    const where = relocate([...new Set(missingLocal().map((t) => t.path))], files);
    lastRelocated = where.size;
    if (where.size) {
      for (const list of [st.library, ...st.playlists.map((p) => p.tracks)])
        for (const t of list) if (t.missing && where.has(t.path)) t.path = where.get(t.path)!;
      libGen++;
    }
    // Files already in the library are not read again.
    const known = new Map(allTracks().filter((t) => !unavailable(t)).map((t) => [t.path, t]));
    const fresh = files.filter((f) => !known.has(f));
    importUpdate({ phase: "reading", done: 0, total: fresh.length });
    const metas = fresh.length ? await library.readMetaBulk(fresh) : [];
    if (imp.cancelled) return toast("Adding music cancelled: nothing was added");
    // Other copies of songs already in the library (or twice in this batch) are left out;
    // the best-quality copy wins.
    const dupes = findDuplicates([...known.values(), ...metas]);
    const added = metas.filter((m) => !dupes.has(m.path));
    // A better copy of a song you already had replaces the old one.
    // (Only where the better copy is new: duplicates already in the library are left to Remove duplicates.)
    const upgraded = [...dupes].filter(([p, keep]) => known.has(p) && !known.has(keep.path)).map(([p]) => p);
    st.library.push(...added);
    if (upgraded.length) applyDuplicateRemoval(new Map(upgraded.map((p) => [p, dupes.get(p)!])));
    const byPath = new Map(added.map((m) => [m.path, m]));
    // When a playlist is open, the songs are added to it too (once each).
    const pl = toPlaylist ? viewPlaylist() : undefined;
    if (pl) {
      const inList = new Set(pl.tracks.map((t) => t.path));
      for (const f of files) {
        const t = byPath.get(f) ?? known.get(f) ?? dupes.get(f);
        if (t && !inList.has(t.path)) (inList.add(t.path), pl.tracks.push(t));
      }
      resyncQueue(`pl:${pl.id}`);
    } else if (toPlaylist && !isGroupView() && !isGridView()) st.view = "all";
    libGen++;
    const found = rematchMissing();
    save();
    renderAll();
    const secs = (performance.now() - imp.start) / 1000;
    const already = files.length - fresh.length;
    const dupCount = metas.length - added.length;
    const notes = [
      already ? `${nf.format(already)} already in your library` : "",
      dupCount ? `${nf.format(dupCount)} duplicate${dupCount === 1 ? "" : "s"} skipped` : "",
      found ? `${nf.format(found)} missing song${found === 1 ? "" : "s"} found${lastRelocated ? " in their new folder" : ""}` : "",
    ].filter(Boolean);
    toast(`Added ${nf.format(added.length)} song${added.length === 1 ? "" : "s"}${notes.length ? ` (${notes.join(", ")})` : ""}${secs > 3 ? ` in ${mins(secs * 1000)}` : ""}`);
  } finally {
    importClose();
  }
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
    ["all", "Songs", icons.music, viewTracks("all").length],
    ["albums", "Albums", icons.disc, groups("album").length],
    ["artists", "Artists", icons.user, groups("artist").length],
    ["history", "Recently played", icons.history, st.history.length],
  ];
  lib.innerHTML = libItems
    .map(([k, name, ico, n]) => `<button data-view="${k}" class="${st.view === k || (k === "albums" && st.view.startsWith("album:")) || (k === "artists" && st.view.startsWith("artist:")) ? "active" : ""}">${ico}<span class="name">${name}</span><span class="count">${n ? nf.format(n) : ""}</span></button>`.replace("<button ", `<button title="${name}" `))
    .join("");
  const navItem = (p: Playlist) => {
    const k = `pl:${p.id}`;
    const playing = st.queueSource === k && playState === "playing";
    return `<button data-view="${k}" title="${esc(p.name)}" class="${st.view === k ? "active" : ""}">${p.cover ? `<img class="pl-thumb" src="${p.cover}" alt="">` : p.spotifyId ? icons.spotify : icons.list}<span class="name">${esc(p.name)}</span>${
        playing ? '<span class="playing-dot"></span>' : `<span class="count">${p.tracks.length ? nf.format(p.tracks.length) : ""}</span>`
      }<span class="del" data-del="${p.id}" title="Delete playlist">✕</span></button>`;
  };
  const sp = st.playlists.filter((p) => p.spotifyId);
  $("nav-playlists").innerHTML = st.playlists.filter((p) => !p.spotifyId).map(navItem).join("");
  $("nav-spotify").innerHTML = sp.map(navItem).join("");
  $("nav-spotify").hidden = $("sp-head").hidden = !sp.length;
}

function filtered(): { t: Track; i: number }[] {
  const all = ordered();
  if (!search) return all;
  const q = search.toLowerCase();
  return all.filter(({ t }) => `${t.title} ${t.artist ?? ""} ${t.album ?? ""}`.toLowerCase().includes(q));
}

function renderGrid() {
  const grid = $("grid-view");
  const kind = st.view === "albums" ? "album" : "artist";
  let gs = groups(kind);
  if (search) {
    const q = search.toLowerCase();
    gs = gs.filter((g) => `${g.name} ${g.sub}`.toLowerCase().includes(q));
  }
  // Artists show artwork from one of their albums; anything without art gets a generated picture.
  grid.innerHTML = gs
    .map((g) => {
      const withArt = g.tracks.find((t) => !isRemote(t)) ?? g.tracks[0];
      const fb = kind === "artist" ? genericCover(`artist:${g.key}`, g.name, true) : trackFallback(g.tracks[0]);
      return `<div class="card ${kind === "artist" ? "artist-card" : ""}" role="button" tabindex="0" data-open="${kind}:${esc(g.key)}">${coverImg(withArt, fb)}<span class="t1">${esc(g.name)}</span><span class="t2">${esc(g.sub)}</span></div>`;
    })
    .join("");
  $("pl-info").textContent = `${gs.length} ${kind === "album" ? "album" : "artist"}${gs.length === 1 ? "" : "s"}`;
}

function renderRows() {
  const grid = isGridView();
  const vp = viewPlaylist();
  $("pl-export").hidden = !vp;
  const nMissing = vp ? vp.tracks.filter(unavailable).length : st.view === "all" ? missingLocal().filter((t) => st.library.includes(t)).length : 0;
  $("pl-fix").hidden = !nMissing;
  $("pl-fix").textContent = `Find missing (${nf.format(nMissing)})`;
  $("pl-dupes").hidden = !(vp || st.view === "all");
  $("grid-view").hidden = !grid;
  $("track-table").hidden = grid;
  $("pl-back").hidden = !isGroupView();
  document.querySelector(".list-head")!.classList.toggle("big", !!vp);
  $<HTMLButtonElement>("pl-cover").disabled = !vp;
  if (grid) {
    $("pl-group-box").hidden = $("pl-fold").hidden = true;
    $("pl-name").textContent = viewName(st.view);
    $<HTMLImageElement>("pl-art").src = genericCover(st.view, viewName(st.view));
    renderGrid();
    return;
  }
  rowsCache = filtered();
  lines = withHeadings(rowsCache);
  classic.refresh();
  const g = groupingOf();
  $("pl-group-box").hidden = !canGroup();
  $<HTMLSelectElement>("pl-group").value = g?.by ?? "";
  $("pl-fold").hidden = !g;
  $("pl-fold").textContent = lines.some((l) => l.head && !l.head.folded) ? "Fold all" : "Unfold all";
  renderHeader();
  const tracks = viewTracks();
  $("track-table").classList.toggle("is-empty", tracks.length === 0);
  $("track-rows").style.height = `${lines.length * ROW_H}px`;
  paintRows(true);
  const total = tracks.reduce((a, t) => a + (t.duration ?? 0), 0);
  $("pl-info").textContent = tracks.length ? `${nf.format(tracks.length)} track${tracks.length > 1 ? "s" : ""} · ${fmt(total)}` : "Empty";
  const name = $("pl-name");
  if (name.getAttribute("contenteditable") !== "true") name.textContent = viewName(st.view);
  name.title = viewPlaylist() ? "Double-click to rename" : "";
  if (vp?.cover) $<HTMLImageElement>("pl-art").src = vp.cover;
  else setCover($<HTMLImageElement>("pl-art"), tracks.find((t) => !isRemote(t)), tracks.length ? undefined : genericCover(st.view, viewName(st.view)));
}

// --- Virtualised track list: only the rows on screen exist in the page ----

const ROW_H = 42;
/** Every song in the view in playing order, including the ones inside folded groups. */
let rowsCache: { t: Track; i: number }[] = [];
/** What the list shows, line by line: songs, with a heading before each group. */
let lines: Line[] = [];

function withHeadings(rows: typeof rowsCache): Line[] {
  const g = groupingOf();
  if (!g) return rows.map(({ t, i }, k) => ({ t, i, n: k + 1 }));
  const flipped = new Set(g.flipped);
  const cur = current()?.path;
  const out: Line[] = [];
  let head: Heading | undefined;
  rows.forEach(({ t, i }, k) => {
    const name = groupName(t, g.by);
    const key = groupKey(name);
    if (head?.key !== key) {
      // While searching, matches are never hidden inside a folded group.
      head = { key, name, count: 0, duration: 0, folded: !search && flipped.has(key) !== g.folded, current: false, first: { t, i } };
      out.push({ head });
    }
    head.count++;
    head.duration += t.duration ?? 0;
    if (t.path === cur) head.current = true;
    if (!head.folded) out.push({ t, i, n: k + 1 });
  });
  return out;
}

function headHtml(h: Heading, k: number) {
  const art = groupingOf()?.by === "letter" ? "" : coverImg(h.first.t);
  return `<div class="ghead ${h.folded ? "folded" : ""} ${h.current ? "playing" : ""}" data-g="${esc(h.key)}" role="button" tabindex="0" aria-expanded="${!h.folded}" style="top:${k * ROW_H}px"><i class="chev"></i>${art}<b>${esc(h.name)}</b><span>${nf.format(h.count)} song${h.count === 1 ? "" : "s"} · ${fmt(h.duration)}</span></div>`;
}
let painted = "";

function rowHtml({ t, i, n }: { t: Track; i: number; n: number }, k: number, cols: ColKey[], cur: Track | undefined, isCurView: boolean, draggable: boolean) {
  const playing = cur && t.path === cur.path && (isCurView || st.view === "all");
  const cls = ["row", playing ? "playing" : "", selected.has(i) ? "sel" : "", isRemote(t) ? "remote" : "", unavailable(t) ? (spotifyReady() && spotifyUriOf(t) ? "via-spotify" : "missing") : ""].join(" ");
  const cells = cols
    .map((c) => {
      if (c === "n") return `<span class="n">${playing ? icons.speaker : n}</span>`;
      const d = COLS[c];
      const tip = c === "title" ? ` title="${esc(t.title)}"` : c === "file" ? ` title="${esc(t.path)}"` : "";
      return `<span class="${d.right ? "r" : ""}"${tip}>${d.cell(t, i)}</span>`;
    })
    .join("");
  return `<div class="${cls}" data-i="${i}" style="top:${k * ROW_H}px" draggable="${draggable}">${cells}<span></span></div>`;
}

function paintRows(force = false) {
  const sc = $("track-scroll");
  const n = lines.length;
  const first = Math.max(0, Math.floor(sc.scrollTop / ROW_H) - 10);
  const last = Math.min(n, Math.ceil((sc.scrollTop + sc.clientHeight) / ROW_H) + 10);
  const key = `${first}:${last}:${n}`;
  if (!force && key === painted) return;
  painted = key;
  const cols = visibleCols();
  const cur = current();
  const isCurView = st.queueSource === st.view || (!st.queueSource && st.view === "history");
  const draggable = canReorder();
  let html = "";
  for (let k = first; k < last; k++) {
    const l = lines[k];
    html += l.head ? headHtml(l.head, k) : rowHtml(l, k, cols, cur, isCurView, draggable);
  }
  $("track-rows").innerHTML = html;
}

function renderHeader() {
  const cols = visibleCols();
  // The # column grows with the number of digits (150,000 songs need six).
  const nW = `${Math.max(44, String(rowsCache.length).length * 9 + 8)}px`;
  $("track-table").style.setProperty("--cols", `${cols.map((c) => (c === "n" ? nW : COLS[c].width)).join(" ")} 28px`);
  const sort = st.sort;
  $("thead").innerHTML =
    cols
      .map((c) => {
        const on = sort && sort.key === c;
        const arrow = on ? (sort!.dir === 1 ? " ▲" : " ▼") : "";
        const tip = c === "n" ? "Original order" : `Sort by ${COLS[c].label.toLowerCase()}`;
        return `<span data-sort="${c}" draggable="true" class="${on ? "sorted" : ""} ${COLS[c].right ? "r" : ""}" title="${tip}. Drag to move">${COLS[c].label}${arrow}</span>`;
      })
      .join("") + `<span class="cols-btn" id="cols-btn" title="Choose columns">⋮</span>`;
}

function renderColMenu() {
  const opts = colOrder().filter((k) => k !== "n" && k !== "title");
  $("col-menu").innerHTML =
    opts.map((k) => `<label><input type="checkbox" data-col="${k}" ${st.columns.includes(k) ? "checked" : ""}> ${COLS[k].label}</label>`).join("") +
    `<div class="hint">Click a column title to sort (again to reverse, a third time to clear). Drag a title to move the column.</div>`;
}

async function renderNowPlaying() {
  const t = current();
  $("np-title").textContent = t?.title ?? "Nothing playing";
  $("np-artist").textContent = t ? [t.artist, fmt(t.duration)].filter(Boolean).join(" · ") : "Drop music here to start";
  const tech = t && unavailable(t) ? `Playing in Spotify${spDevice ? ` · ${spDevice}` : ""}` : [t?.bitrate ? `${t.bitrate} kbps` : "", t?.sampleRate ? `${Math.round(t.sampleRate / 100) / 10} kHz` : ""].filter(Boolean).join("  ");
  $("np-tech").textContent = tech;
  $("np-big-title").textContent = t?.title ?? "—";
  $("np-big-artist").textContent = [t?.artist, t?.album].filter(Boolean).join(" · ");
  document.title = t ? `${t.title}${t.artist ? " – " + t.artist : ""} · Llamp` : "Llamp";
  $("tb-title").textContent = t ? `${t.title}${t.artist ? " – " + t.artist : ""}` : "Llamp";
  for (const id of ["np-art", "np-big-art"]) {
    const img = $<HTMLImageElement>(id);
    if (t) setCover(img, t);
    else img.removeAttribute("src");
  }
}

let rightTab: "next" | "history" = "history";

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
        `<div class="side-item" data-act="${action}"><div class="thumb">${coverImg(t)}</div><div class="t"><div>${esc(t.title)}</div><div>${esc(t.artist ?? "")}</div></div></div>`
    )
    .join("");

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
  classic.refresh();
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
    classic.refresh();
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
// Settings
// ---------------------------------------------------------------------------

const ACCENTS: Record<Accent, { label: string; a: string; b: string; soft: string; pal: number[]; mini: [string, string] }> = {
  orange: { label: "Ember", a: "#ff6a1f", b: "#ffb547", soft: "rgba(255,106,31,.14)", pal: [0.95, 0.25, 0.06, 1, 0.48, 0.12, 1, 0.8, 0.35], mini: ["#ff5a1f", "#ff7a2a"] },
  gold: { label: "Gold", a: "#f2a81d", b: "#ffe08a", soft: "rgba(242,168,29,.15)", pal: [0.79, 0.47, 0.05, 0.97, 0.72, 0.19, 1, 0.92, 0.63], mini: ["#e0960f", "#f7b731"] },
  teal: { label: "Lagoon", a: "#1fb5a8", b: "#7fe3d6", soft: "rgba(31,181,168,.15)", pal: [0.05, 0.42, 0.48, 0.12, 0.71, 0.66, 0.6, 0.95, 0.88], mini: ["#169a8f", "#2fc7b9"] },
  violet: { label: "Neon", a: "#9b5cff", b: "#d3b3ff", soft: "rgba(155,92,255,.16)", pal: [0.35, 0.18, 0.75, 0.61, 0.36, 1, 0.88, 0.75, 1], mini: ["#8447f0", "#a874ff"] },
};

function applySettings() {
  const cfg = st.settings;
  setDefaultCover(cfg.cover ?? "navy");
  const acc = ACCENTS[cfg.accent] ?? ACCENTS.orange;
  const root = document.documentElement.style;
  root.setProperty("--accent", acc.a);
  root.setProperty("--accent-2", acc.b);
  root.setProperty("--accent-soft", acc.soft);
  viz.palette = new Float32Array(acc.pal);
  viz.miniColors = acc.mini;
  viz.showMini = cfg.miniMeter;
  document.querySelector(".miniviz")!.toggleAttribute("hidden", !cfg.miniMeter);
  const app = document.querySelector(".app")!;
  app.classList.toggle("no-right", !cfg.showRight);
  app.classList.toggle("left-collapsed", st.leftCollapsed);
  $("btn-left").title = st.leftCollapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)";
  $("btn-right").title = cfg.showRight ? "Collapse panel (Ctrl+Shift+B)" : "Expand panel (Ctrl+Shift+B)";
}

type SettingsPage = "appearance" | "playback" | "library" | "spotify" | "keys" | "about";
let spStatus: SpotifyStatus | null = null;
let spBusy = false;
let settingsPage: SettingsPage = "appearance";

const toggleRow = (key: string, title: string, desc: string, on: boolean) =>
  `<div class="set-row"><div class="lbl"><div>${title}</div><div>${desc}</div></div><button class="switch ${on ? "on" : ""}" data-toggle="${key}" role="switch" aria-checked="${on}" aria-label="${title}"></button></div>`;

function renderSettings() {
  const pages: [SettingsPage, string][] = [
    ["appearance", "Appearance"],
    ["playback", "Playback"],
    ["library", "Library"],
    ["spotify", "Spotify"],
    ["keys", "Keyboard"],
    ["about", "About"],
  ];
  $("settings-nav").innerHTML = pages.map(([k, l]) => `<button data-page="${k}" class="${settingsPage === k ? "active" : ""}">${l}</button>`).join("");
  const c = st.settings;
  let html = "";
  if (settingsPage === "appearance") {
    const skin = (id: Skin, name: string, desc: string) =>
      `<button class="skin-card ${c.skin === id ? "on" : ""}" data-skin="${id}" role="radio" aria-checked="${c.skin === id}"><img src="/skins/${id}.png" alt=""><b>${name}</b><span>${desc}</span></button>`;
    html =
      `<div class="set-block"><label>Player skin</label><div class="skins" role="radiogroup" aria-label="Player skin">${skin("modern", "Modern", "Library, artwork and visualizer")}${skin("classic", "Throwback", "Compact late-90s player")}</div></div>` +
      // The options below the size are for the modern skin only.
      (classic.active
        ? `<div class="set-row"><div class="lbl"><div>Throwback size</div><div>Original is the true 1990s pixel size.</div></div><select data-select="classicScale">${([[1, "Original"], [2, "Double"], [3, "Triple"]] as const).map(([v, l]) => `<option value="${v}" ${st.classic.scale === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>`
        : `<div class="set-row"><div class="lbl"><div>Accent colour</div><div>Used for highlights, sliders and the visualizer.</div></div><div class="swatches">${(Object.keys(ACCENTS) as Accent[])
        .map((k) => `<button data-accent="${k}" class="${c.accent === k ? "on" : ""}" title="${ACCENTS[k].label}" style="background:linear-gradient(135deg,${ACCENTS[k].b},${ACCENTS[k].a})"></button>`)
        .join("")}</div></div>` +
      `<div class="set-row"><div class="lbl"><div>Cover for songs without artwork</div><div>Shown in lists, albums and the now-playing panel.</div></div><select data-select="cover">${[
        ["navy", "Llama with headphones (navy)"],
        ["neon", "Llama with headphones (neon)"],
        ["generated", "Generated from the album name"],
      ]
        .map(([v, l]) => `<option value="${v}" ${(c.cover ?? "navy") === v ? "selected" : ""}>${l}</option>`)
        .join("")}</select></div>` +
      toggleRow("vizOn", "Visualizer panel", "Show the visualizer above the playlist.", st.vizOn) +
      toggleRow("miniMeter", "Mini meter", "Small level meter in the now-playing card.", c.miniMeter) +
      toggleRow("showRight", "History and now playing column", "The column on the right of the window.", c.showRight) +
      `<div class="set-row"><div class="lbl"><div>Visualizer style</div><div>Double-click the visualizer to cycle styles.</div></div><select data-select="vizMode">${VIZ_MODES.map((m) => `<option value="${m.id}" ${viz.mode === m.id ? "selected" : ""}>${m.label}</option>`).join("")}</select></div>`);
  } else if (settingsPage === "playback") {
    html =
      `<div class="set-row"><div class="lbl"><div>Seek step</div><div>How far the ← and → keys jump.</div></div><select data-select="seekStep">${[5, 10, 15, 30]
        .map((n) => `<option value="${n}" ${c.seekStep === n ? "selected" : ""}>${n} seconds</option>`)
        .join("")}</select></div>` +
      toggleRow("resume", "Resume last track on start", "Reopen where you left off, paused.", c.resume) +
      toggleRow("timeRemaining", "Show remaining time", "The big clock counts down instead of up.", st.timeRemaining) +
      toggleRow("eqEnabled", "Equalizer on", "Apply the equalizer to playback. Open it with E.", st.eq.enabled);
  } else if (settingsPage === "library") {
    const n = allTracks().length;
    html =
      `<div class="set-row"><div class="lbl"><div>Library</div><div>${n} track${n === 1 ? "" : "s"} in ${st.playlists.length} playlist${st.playlists.length === 1 ? "" : "s"}.</div></div><div style="display:flex;gap:8px"><button class="btn" data-action="addFiles">Add files</button><button class="btn" data-action="addFolder">Add folder</button></div></div>` +
      `<div class="set-row"><div class="lbl"><div>Duplicates</div><div>Keep the best-quality copy of each song. Files on disk are not deleted.</div></div><button class="btn" data-action="dupes">Remove duplicates…</button></div>` +
      `<div class="set-row"><div class="lbl"><div>Listening history</div><div>${st.history.length} recently played track${st.history.length === 1 ? "" : "s"}.</div></div><button class="btn danger" data-action="clearHistory">Clear history</button></div>` +
      `<div class="set-row"><div class="lbl"><div>Reset Llamp</div><div>Removes playlists, history and settings. Your music files are not touched.</div></div><button class="btn danger" data-action="reset">Reset…</button></div>`;
  } else if (settingsPage === "spotify") {
    const sp = spStatus;
    const redirect = sp?.redirectUri ?? "http://127.0.0.1:8898/callback";
    html =
      `<div class="set-block"><div class="sp-status ${sp?.connected ? "on" : ""}"><i></i><span>${sp?.connected ? `Connected${sp.user ? ` as <b>${esc(sp.user)}</b>` : ""}` : "Not connected"}</span></div></div>` +
      (sp?.connected && !sp.canPlay
        ? `<div class="set-block"><p class="set-help" style="padding:0">To play missing songs through Spotify, Llamp needs one more permission. Reconnect once to allow it.</p><div class="inline"><button class="btn primary" data-action="spConnect" ${spBusy ? "disabled" : ""}>${spBusy ? "Waiting for browser…" : "Reconnect to Spotify"}</button></div></div>`
        : "") +
      toggleRow("spotifyFill", "Play missing songs through Spotify", "Songs that aren’t on this computer play in your Spotify app, controlled from Llamp. Needs Spotify Premium.", c.spotifyFill) +
      `<div class="set-block"><label for="sp-client">Client ID</label><input class="field" id="sp-client" spellcheck="false" autocomplete="off" placeholder="32-character Client ID from your Spotify app" value="${esc(sp?.clientId ?? "")}">` +
      `<div class="inline">${sp?.connected
        ? `<button class="btn primary" data-action="spImport">Import playlists…</button><button class="btn danger" data-action="spDisconnect">Disconnect</button>`
        : `<button class="btn primary" data-action="spConnect" ${spBusy ? "disabled" : ""}>${spBusy ? "Waiting for browser…" : "Connect to Spotify"}</button>`}</div></div>` +
      `<div class="set-block"><label>One-time setup</label><ol class="set-help">
        <li>Open the <b>Spotify Developer Dashboard</b> (developer.spotify.com/dashboard), sign in and choose <b>Create app</b>.</li>
        <li>Under <b>Redirect URIs</b> add <span class="copyable">${esc(redirect)}</span> <button class="btn small" data-action="spCopy">Copy</button> and tick <b>Web API</b>.</li>
        <li>In <b>User Management</b>, add the email of the Spotify account you will sign in with.</li>
        <li>Copy the app’s <b>Client ID</b> into the box above and press <b>Connect</b>. No client secret is needed.</li>
      </ol></div>` +
      `<div class="set-block"><label>How imported playlists work</label><p class="set-help" style="padding:0">Each track is matched to a file in your library by artist and title. Matches play in Llamp; the rest show a Spotify badge and play through your Spotify app, with Llamp’s play, pause, skip, seek and volume controls. The equalizer and visualizer only work on local songs, because Spotify plays its own sound. Spotify only lets development apps read playlists you own or collaborate on. Re-importing a playlist updates it.</p></div>`;
  } else if (settingsPage === "keys") {
    const keys: [string, string][] = [
      ["Z", "Previous"], ["X", "Play / restart"], ["C or Space", "Pause / resume"], ["V", "Stop"], ["B", "Next"],
      ["S", "Shuffle"], ["R", "Repeat"], ["E", "Equalizer"], ["J", "Search"], ["L or Ctrl+O", "Add files"],
      ["← / →", `Seek ${c.seekStep} s`], ["↑ / ↓", "Volume"], ["Enter", "Play selected"], ["Delete", "Remove selected"],
      ["Ctrl+,", "Settings"], ["Ctrl+B", "Collapse left sidebar"], ["Ctrl+Shift+B", "Show / hide right panel"], ["Media keys", isWindows ? "Work system-wide" : "Work system-wide through MPRIS"],
    ];
    html = `<div class="keys">${keys.map(([k, d]) => `<kbd>${k}</kbd><span>${d}</span>`).join("")}</div>`;
  } else {
    html = `<div class="about"><img src="/logo.svg" alt=""><div><h3 style="margin:0 0 4px;text-transform:none;letter-spacing:0;font-size:18px">Llamp ${APP_VERSION}</h3><div class="muted">A modern, skinnable music player. Rust audio engine, TypeScript interface, built with Tauri.</div></div></div>`;
  }
  $("settings-pages").innerHTML = html;
}

function openSettings(open = true) {
  $("settings").hidden = !open;
  if (open) renderSettings();
}

function wireSettings() {
  $("btn-settings").innerHTML = icons.gear;
  $("settings-close").innerHTML = icons.x;
  $("btn-settings").onclick = () => openSettings(true);
  $("settings-close").onclick = () => openSettings(false);
  $("settings").addEventListener("click", (e) => {
    if (e.target === $("settings")) openSettings(false);
  });
  $("settings-nav").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
    if (!b) return;
    settingsPage = b.dataset.page as SettingsPage;
    if (settingsPage === "spotify") refreshSpotify();
    renderSettings();
  });
  const pages = $("settings-pages");
  pages.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const acc = el.closest<HTMLElement>("[data-accent]");
    const tog = el.closest<HTMLElement>("[data-toggle]");
    const act = el.closest<HTMLElement>("[data-action]");
    const skin = el.closest<HTMLElement>("[data-skin]");
    if (skin) return void setSkin(skin.dataset.skin as Skin);
    if (acc) st.settings.accent = acc.dataset.accent as Accent;
    else if (tog) {
      const k = tog.dataset.toggle!;
      if (k === "vizOn") (st.vizOn = !st.vizOn), (viz.enabled = st.vizOn && !classic.active);
      else if (k === "timeRemaining") st.timeRemaining = !st.timeRemaining;
      else if (k === "eqEnabled") $("eq-on").click();
      else (st.settings as unknown as Record<string, boolean>)[k] = !(st.settings as unknown as Record<string, boolean>)[k];
    } else if (act) {
      const a = act.dataset.action;
      if (a === "addFiles") addFilesDialog();
      if (a === "addFolder") addFolderDialog();
      if (a === "clearHistory") (st.history = []), toast("History cleared");
      if (a === "spCopy") {
        navigator.clipboard?.writeText(spStatus?.redirectUri ?? "http://127.0.0.1:8898/callback").catch(() => {});
        return toast("Redirect URI copied");
      }
      if (a === "spConnect") return spotifyConnect();
      if (a === "spDisconnect") {
        spotify.disconnect().then(refreshSpotify).catch((err) => toast(String(err)));
        return;
      }
      if (a === "spImport") return openSpotifyImport();
      if (a === "dupes") return openSettings(false), removeDuplicates(true);
      if (a === "reset") {
        if (!act.classList.contains("confirm")) {
          act.classList.add("confirm");
          act.textContent = "Click again to reset";
          return;
        }
        localStorage.removeItem(STORE_KEY);
        location.reload();
        return;
      }
    } else return;
    save();
    applySettings();
    renderAll();
    renderSettings();
  });
  pages.addEventListener("change", (e) => {
    const sel = (e.target as HTMLElement).closest<HTMLSelectElement>("[data-select]");
    if (!sel) return;
    if (sel.dataset.select === "seekStep") st.settings.seekStep = +sel.value;
    if (sel.dataset.select === "cover") {
      st.settings.cover = sel.value as DefaultCover;
      applySettings();
      renderAll();
    }
    if (sel.dataset.select === "classicScale") classic.setScale(+sel.value as 1 | 2 | 3);
    if (sel.dataset.select === "vizMode") {
      viz.mode = st.vizMode = sel.value as VizMode;
      renderVizModes();
    }
    save();
  });
}

// ---------------------------------------------------------------------------
// Playlist files and Spotify import
// ---------------------------------------------------------------------------

async function importPlaylistFile(path: string) {
  try {
    const imp = await plFiles.import(path);
    if (!imp.entries.length) return toast(`“${imp.name}” has no songs Llamp can play`);
    const known = new Map(allTracks().filter((t) => !unavailable(t)).map((t) => [t.path, t]));
    const toRead = [...new Set(imp.entries.filter((e) => e.exists && !known.has(e.path)).map((e) => e.path))];
    const metas = toRead.length ? await library.readMetaBulk(toRead) : [];
    for (const m of metas) known.set(m.path, m);
    st.library.push(...metas);
    const tracks: Track[] = imp.entries.map((e) => {
      const t = e.exists ? known.get(e.path) : undefined;
      if (t) return t;
      const g = guessFromName(e.path);
      return { path: e.path, title: e.title || g.title, artist: e.artist ?? g.artist ?? null, duration: e.duration ?? null, missing: true };
    });
    const pl: Playlist = { id: uid(), name: imp.name, tracks };
    st.playlists.push(pl);
    libGen++;
    rematchMissing(pl); // moved files are often still in the library
    st.view = `pl:${pl.id}`;
    save();
    renderAll();
    const miss = pl.tracks.filter(unavailable).length;
    toast(`Imported “${imp.name}”: ${nf.format(tracks.length - miss)} of ${nf.format(tracks.length)} songs found${miss ? `, ${nf.format(miss)} greyed out` : ""}`);
  } catch (e) {
    toast(`Could not import ${baseName(path)}: ${e}`);
  }
}

async function importPlaylistDialog() {
  const res = await openDialog({ multiple: true, filters: [{ name: "Playlists", extensions: PLAYLIST_EXTS }] });
  if (!res) return;
  for (const p of Array.isArray(res) ? res : [res]) await importPlaylistFile(p);
}

async function exportPlaylist() {
  const pl = viewPlaylist();
  if (!pl) return;
  const safe = pl.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "playlist";
  const path = await saveDialog({ defaultPath: `${safe}.m3u8`, filters: [{ name: "M3U8 playlist", extensions: ["m3u8", "m3u"] }] });
  if (!path) return;
  try {
    await plFiles.export(path, pl.name, pl.tracks.map(({ path, title, artist, duration }) => ({ path, title, artist, duration })));
    const skipped = pl.tracks.filter(isRemote).length;
    toast(`Saved ${baseName(path)}${skipped ? ` (${skipped} Spotify-only track${skipped === 1 ? "" : "s"} left out)` : ""}`);
  } catch (e) {
    toast(`Export failed: ${e}`);
  }
}

async function refreshSpotify() {
  const before = spotifyReady();
  spStatus = await spotify.status().catch(() => null);
  if (before !== spotifyReady()) renderRows();
  if (!$("settings").hidden && settingsPage === "spotify") renderSettings();
}

async function spotifyConnect() {
  const id = ($("sp-client") as HTMLInputElement | null)?.value.trim() ?? "";
  spBusy = true;
  renderSettings();
  toast("Sign in to Spotify in your browser…");
  try {
    spStatus = await spotify.connect(id);
    toast(`Connected to Spotify${spStatus.user ? ` as ${spStatus.user}` : ""}`);
    renderRows();
  } catch (e) {
    toast(String(e));
  } finally {
    spBusy = false;
    await refreshSpotify();
    renderSettings();
  }
}

/** Normalised "artist|title" key used to match Spotify tracks to local files. */
function matchKey(artist: string | null | undefined, title: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s*[([].*?(feat|ft\.|with|remaster|live|version|edit|mix).*?[)\]]/g, "")
      .replace(/\s+-\s+.*(remaster|version|edit|live|mono|stereo).*$/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const firstArtist = (artist ?? "").split(/,|&| feat\.? | ft\.? | x /i)[0];
  return `${clean(firstArtist)}|${clean(title)}`;
}

let spLists: SpotifyPlaylist[] = [];

async function openSpotifyImport() {
  openSettings(false);
  const status = await spotify.status().catch(() => null);
  if (!status?.connected) {
    settingsPage = "spotify";
    await refreshSpotify();
    openSettings(true);
    return toast("Connect to Spotify first");
  }
  $("sp-import").hidden = false;
  $("sp-list").innerHTML = '<div class="side-empty">Loading your playlists…</div>';
  try {
    spLists = await spotify.playlists();
  } catch (e) {
    $("sp-list").innerHTML = `<div class="side-empty">${esc(String(e))}</div>`;
    return;
  }
  const already = new Set(st.playlists.map((p) => p.spotifyId).filter(Boolean));
  $("sp-list").innerHTML = spLists.length
    ? spLists
        .map(
          (p, i) =>
            `<label class="sp-item">${p.image ? `<img src="${esc(p.image)}" alt="">` : '<div class="ph"></div>'}<div class="t"><div>${esc(p.name)}</div><div>${esc(p.owner)} · ${p.total} track${p.total === 1 ? "" : "s"}${already.has(p.id) ? " · imported" : ""}</div></div><input type="checkbox" data-i="${i}"></label>`
        )
        .join("")
    : '<div class="side-empty">No playlists found on this Spotify account.</div>';
}

async function importSpotifySelected() {
  const picks = [...$("sp-list").querySelectorAll<HTMLInputElement>("input:checked")].map((c) => spLists[+c.dataset.i!]);
  if (!picks.length) return toast("Tick at least one playlist");
  const btn = $<HTMLButtonElement>("sp-go");
  btn.disabled = true;
  const local = new Map<string, Track>();
  for (const t of allTracks()) if (!isRemote(t)) local.set(matchKey(t.artist, t.title), t);
  let matched = 0;
  let total = 0;
  try {
    for (const [k, p] of picks.entries()) {
      btn.textContent = `Importing ${k + 1} of ${picks.length}…`;
      const items = await spotify.tracks(p.id);
      const tracks: Track[] = items.map((it) => {
        const hit = local.get(matchKey(it.artist, it.title));
        total++;
        if (hit) return matched++, { ...hit, spotifyUri: it.uri };
        return { path: it.uri, title: it.title, artist: it.artist, album: it.album, duration: it.duration, trackNo: it.trackNo, source: "spotify", missing: true, spotifyUri: it.uri, image: it.image };
      });
      const existing = st.playlists.find((x) => x.spotifyId === p.id);
      if (existing) {
        existing.tracks = tracks;
        existing.name = p.name;
        resyncQueue(`pl:${existing.id}`);
      } else st.playlists.push({ id: uid(), name: p.name, tracks, spotifyId: p.id });
      libGen++;
    }
    save();
    renderAll();
    $("sp-import").hidden = true;
    toast(`Imported ${picks.length} playlist${picks.length === 1 ? "" : "s"}: ${matched} of ${total} tracks found on this computer`);
  } catch (e) {
    toast(String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = "Import selected";
  }
}

function wireImports() {
  $("ico-new").innerHTML = icons.plus;
  $("ico-import").innerHTML = icons.importList;
  $("ico-spotify").innerHTML = icons.spotify;
  $("btn-import-pl").onclick = () => importPlaylistDialog();
  $("btn-import-sp").onclick = () => openSpotifyImport();
  $("pl-export").onclick = () => exportPlaylist();
  $("sp-close").innerHTML = icons.x;
  $("sp-close").onclick = () => ($("sp-import").hidden = true);
  $("sp-import").addEventListener("click", (e) => {
    if (e.target === $("sp-import")) $("sp-import").hidden = true;
  });
  $("sp-go").onclick = () => importSpotifySelected();
}

// ---------------------------------------------------------------------------
// Title bar and sidebars
// ---------------------------------------------------------------------------

function toggleLeft() {
  st.leftCollapsed = !st.leftCollapsed;
  save();
  applySettings();
}
function toggleRight() {
  st.settings.showRight = !st.settings.showRight;
  save();
  applySettings();
}

function wireTitlebar() {
  const win = getCurrentWindow();
  $("btn-left").innerHTML = icons.sideLeft;
  $("btn-right").innerHTML = icons.sideRight;
  $("win-min").innerHTML = icons.winMin;
  $("win-max").innerHTML = icons.winMax;
  $("win-close").innerHTML = icons.x;
  $("btn-left").onclick = toggleLeft;
  $("btn-right").onclick = toggleRight;
  $("win-min").onclick = () => win.minimize();
  $("win-max").onclick = () => win.toggleMaximize();
  $("win-close").onclick = () => win.close();
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

const viz = new Visualizer($<HTMLCanvasElement>("viz"), $<HTMLCanvasElement>("miniviz"));
viz.mode = st.vizMode;
viz.enabled = st.vizOn;
const classic = makeClassic();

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
  classic.frame(f, position, duration);
  if (prevState !== playState) {
    $("btn-play").innerHTML = playState === "playing" ? icons.pause : icons.play;
    renderNav();
    renderToggles();
  }
}

function selectRow(i: number, e: MouseEvent | KeyboardEvent) {
  if (e.shiftKey && anchor >= 0) {
    // Ranges follow the order on screen, which may be sorted.
    selected = new Set();
    const pos = (x: number) => lines.findIndex((r) => r.i === x);
    const [a, b] = [pos(anchor), pos(i)].sort((x, y) => x - y);
    for (let k = Math.max(0, a); k <= b; k++) if (lines[k].t) selected.add(lines[k].i!);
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
  classic.selectionChanged();
}

/** Moves a song (or the whole selection it belongs to) so it sits before position `to`. */
function moveRows(pl: Playlist, from: number, to: number) {
  const ids = selected.has(from) ? selected : new Set([from]);
  const moving = pl.tracks.filter((_, i) => ids.has(i));
  to -= [...ids].filter((i) => i < to).length;
  pl.tracks = pl.tracks.filter((_, i) => !ids.has(i));
  pl.tracks.splice(to, 0, ...moving);
  selected = new Set(moving.map((_, k) => to + k));
  resyncQueue(st.view);
  save();
  renderAll();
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

function newPlaylist() {
  const p: Playlist = { id: uid(), name: `Playlist ${st.playlists.length + 1}`, tracks: [] };
  st.playlists.push(p);
  switchView(`pl:${p.id}`);
  return p;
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

interface MenuItem {
  text: string;
  action: () => void;
}
function showMenu(x: number, y: number, items: MenuItem[]) {
  const ctx = $("ctx-menu");
  ctx.replaceChildren(
    ...items.map(({ text, action }) => {
      const b = document.createElement("button");
      b.textContent = text;
      b.onclick = () => {
        ctx.hidden = true;
        action();
      };
      return b;
    })
  );
  ctx.hidden = !items.length;
  ctx.style.left = `${Math.min(x, innerWidth - ctx.offsetWidth - 8)}px`;
  ctx.style.top = `${Math.min(y, innerHeight - ctx.offsetHeight - 8)}px`;
}

function rowItems(i: number): MenuItem[] {
  const t = viewTracks()[i];
  if (!t) return [];
  const uri = t.spotifyUri ?? (isRemote(t) ? t.path : undefined);
  const pl = viewPlaylist();
  return [
    ...(playable(t) ? [{ text: "Play", action: () => void playFromView(st.view, i) }] : []),
    ...(unavailable(t)
      ? [{ text: "Locate local file…", action: () => void locateTrack(t) }, { text: "Find missing songs in a folder…", action: () => void findMissing() }]
      : []),
    ...(uri ? [{ text: "Open in Spotify", action: () => void spotify.open(uri).catch((e) => toast(String(e))) }] : []),
    ...(pl || st.view === "history" ? [{ text: `Remove from ${pl ? "playlist" : "history"}`, action: () => removeSelected() }] : []),
  ];
}
function groupItems(key: string): MenuItem[] {
  const by = groupingOf()?.by;
  if (!by) return [];
  const songs = rowsCache.filter(({ t }) => groupKey(groupName(t, by)) === key);
  const first = songs.find(({ t }) => playable(t));
  return [
    ...(first ? [{ text: "Play from here", action: () => void playFromView(st.view, first.i) }] : []),
    { text: "Select these songs", action: () => ((selected = new Set(songs.map((x) => x.i))), renderRows()) },
    { text: "Fold all groups", action: () => foldAll(true) },
    { text: "Unfold all groups", action: () => foldAll(false) },
  ];
}

// --- Playlist covers ---------------------------------------------------------

const COVER_PX = 480;
function coverItems(pl: Playlist): MenuItem[] {
  return [
    { text: pl.cover ? "Change cover…" : "Choose cover…", action: () => void chooseCover(pl) },
    ...(pl.cover
      ? [{
          text: "Remove cover",
          action: () => {
            delete pl.cover;
            save();
            renderAll();
          },
        }]
      : []),
  ];
}
/** Keeps a small square copy with the playlist, so the original can be moved or deleted. */
async function chooseCover(pl: Playlist) {
  const path = await openDialog({ multiple: false, filters: [{ name: "Pictures", extensions: IMAGE_EXTS }] });
  if (!path || Array.isArray(path)) return;
  try {
    const img = new Image();
    img.src = await library.readImage(path);
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement("canvas");
    c.width = c.height = Math.min(COVER_PX, side);
    const g = c.getContext("2d")!;
    g.fillStyle = "#1f232a"; // shows through transparent pictures
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, c.width, c.height);
    pl.cover = c.toDataURL("image/jpeg", 0.88);
    save();
    renderAll();
  } catch (e) {
    console.error("cover", e);
    toast("Couldn’t open that picture");
  }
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
      delete st.grouping[`pl:${pl.id}`];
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
  $("nav-spotify").addEventListener("click", navClick);
  for (const id of ["nav-playlists", "nav-spotify"])
    $(id).addEventListener("contextmenu", (e) => {
      const v = (e.target as HTMLElement).closest<HTMLElement>("[data-view]")?.dataset.view as ViewKey | undefined;
      const pl = v && viewPlaylist(v);
      if (!pl) return;
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [...coverItems(pl), { text: "Rename", action: () => (switchView(v), startRename()) }]);
    });
  $("pl-cover").onclick = () => {
    const pl = viewPlaylist();
    if (!pl) return;
    if (!pl.cover) return void chooseCover(pl);
    const b = $("pl-cover").getBoundingClientRect();
    showMenu(b.left, b.bottom + 6, coverItems(pl));
  };
  $("pl-group").addEventListener("change", (e) => {
    setGrouping(((e.target as HTMLSelectElement).value || null) as GroupBy | null);
    (e.target as HTMLSelectElement).blur();
  });
  $("pl-fold").onclick = () => foldAll(lines.some((l) => l.head && !l.head.folded));
  $("pl-fix").onclick = () => findMissing();
  $("pl-dupes").onclick = () => removeDuplicates();

  // Right-click a song: locate a missing file, open in Spotify, remove.
  const ctx = $("ctx-menu");
  $("track-rows").addEventListener("contextmenu", (e) => {
    const head = (e.target as HTMLElement).closest<HTMLElement>(".ghead");
    const r = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!r && !head) return;
    e.preventDefault();
    if (head) return showMenu(e.clientX, e.clientY, groupItems(head.dataset.g!));
    const i = +r!.dataset.i!;
    if (!selected.has(i)) selectRow(i, e);
    showMenu(e.clientX, e.clientY, rowItems(i));
  });
  document.addEventListener("mousedown", (e) => {
    if (!ctx.hidden && !(e.target as HTMLElement).closest("#ctx-menu")) ctx.hidden = true;
  });
  $("btn-new-pl").onclick = () => {
    newPlaylist();
    startRename();
  };
  $("btn-add-files").onclick = () => addFilesDialog();
  $("btn-add-folder").onclick = () => addFolderDialog();
  $("pl-name").addEventListener("dblclick", startRename);
  $("pl-back").onclick = () => switchView(st.view.startsWith("album:") ? "albums" : "artists");
  $("grid-view").addEventListener("click", (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>("[data-open]");
    if (c) switchView(c.dataset.open as ViewKey);
  });
  $("grid-view").addEventListener("keydown", (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>("[data-open]");
    if (c && (e.key === "Enter" || e.key === " ")) (e.preventDefault(), e.stopPropagation(), switchView(c.dataset.open as ViewKey));
  });

  // Columns: click a title to sort (ascending, descending, off); ⋮ picks which show.
  $("thead").addEventListener("click", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>("span");
    if (!h) return;
    if (h.id === "cols-btn") {
      const m = $("col-menu");
      m.hidden = !m.hidden;
      if (!m.hidden) renderColMenu();
      return;
    }
    const key = h.dataset.sort as ColKey | undefined;
    if (!key) return;
    const s0 = st.sort;
    st.sort = key === "n" ? null : !s0 || s0.key !== key ? { key, dir: 1 } : s0.dir === 1 ? { key, dir: -1 } : null;
    selected.clear();
    resyncQueue(st.view);
    save();
    renderRows();
  });
  // Drag a column title onto another to move it there.
  let dragCol: ColKey | null = null;
  const thead = $("thead");
  const clearMarks = () => thead.querySelectorAll(".drop-before, .drop-after, .drag-src").forEach((x) => x.classList.remove("drop-before", "drop-after", "drag-src"));
  thead.addEventListener("dragstart", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>("[data-sort]");
    if (!h) return;
    dragCol = h.dataset.sort as ColKey;
    h.classList.add("drag-src");
    e.dataTransfer!.effectAllowed = "move";
    e.dataTransfer!.setData("text/plain", dragCol);
    e.stopPropagation();
  });
  const dropSide = (h: HTMLElement, x: number) => (x > h.getBoundingClientRect().left + h.offsetWidth / 2 ? "after" : "before");
  thead.addEventListener("dragover", (e) => {
    if (!dragCol) return;
    const h = (e.target as HTMLElement).closest<HTMLElement>("[data-sort]");
    e.preventDefault();
    e.stopPropagation();
    thead.querySelectorAll(".drop-before, .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    if (h && h.dataset.sort !== dragCol) h.classList.add(`drop-${dropSide(h, e.clientX)}`);
  });
  thead.addEventListener("drop", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>("[data-sort]");
    e.preventDefault();
    e.stopPropagation();
    const src = dragCol;
    dragCol = null;
    clearMarks();
    if (!h || !src || h.dataset.sort === src) return;
    const order = colOrder().filter((k) => k !== src);
    let at = order.indexOf(h.dataset.sort as ColKey);
    if (dropSide(h, e.clientX) === "after") at++;
    order.splice(at, 0, src);
    st.colOrder = order;
    save();
    renderRows();
  });
  thead.addEventListener("dragend", () => ((dragCol = null), clearMarks()));

  // Fold sidebar sections by clicking their titles.
  const secNav: Record<string, string> = { lib: "nav-lib", pl: "nav-playlists", sp: "nav-spotify" };
  const toggleSection = (h: HTMLElement) => {
    const k = h.dataset.sec!;
    st.closedSections = st.closedSections.includes(k) ? st.closedSections.filter((x) => x !== k) : [...st.closedSections, k];
    applySections();
    save();
  };
  document.querySelectorAll<HTMLElement>(".sidebar h3.sec").forEach((h) => {
    h.addEventListener("click", () => toggleSection(h));
    h.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggleSection(h)));
  });
  function applySections() {
    for (const [k, id] of Object.entries(secNav)) {
      const closed = st.closedSections.includes(k);
      $(id).classList.toggle("sec-closed", closed);
      const h = document.querySelector<HTMLElement>(`.sidebar h3[data-sec="${k}"]`)!;
      h.classList.toggle("closed", closed);
      h.title = closed ? "Show this section" : "Hide this section";
      h.setAttribute("aria-expanded", String(!closed));
    }
  }
  applySections();

  $("col-menu").addEventListener("change", (e) => {
    const c = e.target as HTMLInputElement;
    const k = c.dataset.col as ColKey;
    st.columns = c.checked ? [...new Set([...st.columns, k])] : st.columns.filter((x) => x !== k);
    if (!c.checked && st.sort?.key === k) st.sort = null;
    save();
    renderRows();
  });
  document.addEventListener("mousedown", (e) => {
    const m = $("col-menu");
    if (!m.hidden && !(e.target as HTMLElement).closest("#col-menu, #cols-btn")) m.hidden = true;
  });
  let rafPaint = 0;
  $("track-scroll").addEventListener("scroll", () => {
    if (!rafPaint) rafPaint = requestAnimationFrame(() => ((rafPaint = 0), paintRows()));
  });
  new ResizeObserver(() => paintRows()).observe($("track-scroll"));
  $("imp-cancel").onclick = () => {
    imp.cancelled = true;
    $("imp-phase").textContent = "Cancelling…";
    library.cancel().catch(() => {});
  };

  // Track table
  const rows = $("track-rows");
  rows.addEventListener("keydown", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>(".ghead");
    if (!h || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    const key = h.dataset.g!;
    toggleGroup(key);
    rows.querySelector<HTMLElement>(`.ghead[data-g="${CSS.escape(key)}"]`)?.focus();
  });
  rows.addEventListener("click", (e) => {
    const h = (e.target as HTMLElement).closest<HTMLElement>(".ghead");
    if (h) return toggleGroup(h.dataset.g!);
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
    if (!pl || dragFrom < 0 || !canReorder()) return;
    moveRows(pl, dragFrom, r ? +r.dataset.i! : pl.tracks.length);
    dragFrom = -1;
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
    if (e.ctrlKey && e.key === ",") return (e.preventDefault(), openSettings(!!$("settings").hidden));
    const typing = tgt.matches("input[type=search], input[type=text], [contenteditable=true]");
    if (classic.active && !typing && !document.querySelector(".modal:not([hidden])") && classic.key(e)) return;
    if (e.ctrlKey && e.key.toLowerCase() === "b") return (e.preventDefault(), e.shiftKey ? toggleRight() : toggleLeft());
    if (!$("sp-import").hidden) {
      if (e.key === "Escape") $("sp-import").hidden = true;
      return;
    }
    if (!$("settings").hidden) {
      if (e.key === "Escape") openSettings(false);
      return;
    }
    if (typing) {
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
      case "x": playOrRestart(); break;
      case "c": case " ": e.preventDefault(); playState === "playing" ? player.pause() : playPause(); break;
      case "v": player.stop(); break;
      case "b": next(); break;
      case "s": $("btn-shuffle").click(); break;
      case "e": $("btn-eq").click(); break;
      case "r": $("btn-repeat").click(); break;
      case "l": addFilesDialog(); break;
      case "j": e.preventDefault(); $("search").focus(); break;
      case "arrowleft": player.seek(Math.max(0, position - st.settings.seekStep)); break;
      case "arrowright": player.seek(position + st.settings.seekStep); break;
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

/** Library, playlists and history live in a file; older versions kept them in browser storage. */
async function loadLibraryFile() {
  const raw = await stateFile.load().catch(() => null);
  if (raw) {
    try {
      const d = JSON.parse(raw);
      for (const k of HEAVY) if (Array.isArray(d[k])) (st as any)[k] = d[k];
      lastHeavy = raw;
    } catch (e) {
      console.error("library file unreadable", e);
    }
  } else if (localStorage.getItem(STORE_KEY)) flush(); // migrate
  if (!st.playlists.length) st.playlists.push({ id: uid(), name: "My playlist", tracks: [] });
  st.queueIndex = Math.min(st.queueIndex, st.queue.length - 1);
  libGen++;
  // Greyed-out playlist songs that have since turned up in the library.
  if (rematchMissing()) save();
  // Then, without holding up the window, look for files that have moved.
  setTimeout(() => checkGone(), 1500);
}

// ---------------------------------------------------------------------------
// Throwback skin
// ---------------------------------------------------------------------------

async function setSkin(skin: Skin) {
  if (st.settings.skin === skin) return;
  st.settings.skin = skin;
  openSettings(false);
  if (skin === "classic") {
    await enterClassic();
    toast("Throwback skin on. Click the gold bolt for Settings");
  } else {
    viz.enabled = st.vizOn;
    await classic.exit();
    renderAll();
  }
  save();
}
async function enterClassic(startup = false) {
  // This skin lists songs, so open what is playing instead of an album or artist grid.
  if (isGridView()) st.view = st.queueSource && !isGridView(st.queueSource) ? st.queueSource : "all";
  search = $<HTMLInputElement>("search").value = "";
  viz.enabled = false;
  await classic.enter(startup);
  renderAll();
}

async function runClassic(c: Command) {
  const pl = viewPlaylist();
  const win = getCurrentWindow();
  const pick = (ids: Iterable<number>) => ((selected = new Set(ids)), renderRows());
  switch (c) {
    case "prev": return prev();
    case "play": return void playOrRestart();
    case "pause": return playState === "stopped" ? undefined : playPause();
    case "stop": return player.stop();
    case "next": return next();
    case "addFiles": return addFilesDialog();
    case "addFolder": return addFolderDialog();
    case "shuffle": $("btn-shuffle").click(); return classic.flash(`Shuffle: ${st.shuffle ? "on" : "off"}`, 1200);
    case "repeat": $("btn-repeat").click(); return classic.flash(`Repeat: ${st.repeat}`, 1200);
    case "time": return $("np-time").click();
    case "settings": settingsPage = "appearance"; return openSettings(true);
    case "modern": return setSkin("modern");
    case "close": return win.close();
    case "minimize": return win.minimize();
    case "removeSelected": return removeSelected();
    case "dupes": return removeDuplicates();
    case "findMissing": return findMissing();
    case "newPlaylist": return toast(`New playlist: ${newPlaylist().name}`);
    case "savePlaylist": return pl ? exportPlaylist() : toast("Open a playlist to save it");
    case "loadPlaylist": return importPlaylistDialog();
    case "saveEqPreset": return $("eq-save").click();
    case "selectAll": return pick(rowsCache.map((r) => r.i));
    case "selectNone": return pick([]);
    case "invert": return pick(rowsCache.filter((r) => !selected.has(r.i)).map((r) => r.i));
    case "crop":
    case "clear": {
      if (!pl) return toast("Open a playlist to remove songs from it");
      const keep = c === "crop" ? selected : new Set<number>();
      if (c === "crop" && !keep.size) return toast("Select the songs to keep first");
      const n = pl.tracks.length - keep.size;
      if (!n) return;
      if (!(await ask(`Remove ${nf.format(n)} song${n === 1 ? "" : "s"} from “${pl.name}”?`, "The songs stay in your library, and <b>files on your disk are not deleted.</b>", "Remove"))) return;
      pl.tracks = pl.tracks.filter((_, i) => keep.has(i));
      selected.clear();
      resyncQueue(st.view);
      save();
      return renderAll();
    }
  }
}

function makeClassic() {
  return new ClassicSkin({
    get cfg() {
      return st.classic;
    },
    save,
    run: (c) => void runClassic(c),
    current,
    toggles: () => ({ shuffle: st.shuffle, repeat: st.repeat, remaining: st.timeRemaining, volume: st.muted ? 0 : st.volume }),
    eq: () => st.eq,
    setVolume: (v) => {
      st.volume = v;
      st.muted = false;
      applyVolume();
    },
    setBalance: (v) => void player.setBalance(v),
    seek: (s) => void player.seek(s),
    setEqOn: (on) => st.eq.enabled !== on && $("eq-on").click(),
    setBand: (i, v) => {
      if (i < 0) preampSlider.set((st.eq.preamp = v));
      else {
        bandSliders[i].set((st.eq.gains[i] = v));
        st.eq.preset = $<HTMLSelectElement>("eq-preset").value = "";
      }
      pushEq();
    },
    setEq: (preamp, gains, preset) => {
      preampSlider.set((st.eq.preamp = preamp));
      applyGains(gains, preset);
    },
    presets: () => [
      ...Object.entries(BUILTIN_PRESETS).map(([name, gains]) => ({ name, gains, custom: false })),
      ...Object.entries(st.customPresets).map(([name, gains]) => ({ name, gains, custom: true })),
    ],
    bands: BAND_LABELS,
    rows: () => rowsCache,
    lines: () => lines,
    grouping: () => (canGroup() ? (groupingOf()?.by ?? "none") : null),
    groupChoices: () => Object.entries(GROUP_LABELS).map(([by, label]) => ({ by, label })),
    setGrouping: (by) => setGrouping(by as GroupBy | null),
    toggleGroup,
    foldAll,
    selection: () => selected,
    select: selectRow,
    playRow: (i) => void playFromView(st.view, i),
    canReorder,
    move: (from, to) => {
      const pl = viewPlaylist();
      if (pl) moveRows(pl, from, to);
    },
    views: () => [
      { key: "all", name: "All songs", group: "library" as const, active: st.view === "all" },
      { key: "history", name: "Recently played", group: "library" as const, active: st.view === "history" },
      ...st.playlists.map((p) => ({ key: `pl:${p.id}`, name: p.name, group: "playlists" as const, active: st.view === `pl:${p.id}` })),
    ],
    openView: (k) => {
      switchView(k as ViewKey);
      toast(viewName(st.view));
    },
    sortBy: (key) => {
      st.sort = key ? { key, dir: st.sort?.key === key && st.sort.dir === 1 ? -1 : 1 } : null;
      selected.clear();
      resyncQueue(st.view);
      save();
      renderRows();
    },
    rowMenu: rowItems,
    search: (q) => {
      search = q;
      renderRows();
    },
    isPlaying: (t) => t.path === current()?.path,
    isUnavailable: unavailable,
  });
}

async function main() {
  setupPlatform();
  if (st.settings.skin === "classic") document.body.classList.add("classic"); // no flash of the modern skin
  await loadLibraryFile();
  wire();
  wireSettings();
  wireTitlebar();
  wireImports();
  await refreshSpotify();
  applySettings();
  setupEq();
  applyVolume();
  renderAll();
  if (st.settings.skin === "classic") await enterClassic(true);
  await library.onProgress(importUpdate);
  await player.onFrame(onFrame);
  await player.onEnded(() => next(true));
  await player.onNotice((msg) => toast(msg));
  await player.onSpotify(({ uri, image, device }) => {
    const t = current();
    if (!t || spotifyUriOf(t) !== uri) return;
    spDevice = device ?? "";
    if (image && !t.image) (t.image = image), save(), renderSide();
    renderNowPlaying();
  });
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
  if (current() && st.settings.resume) {
    const t = current()!;
    const uri = unavailable(t) ? spotifyUriOf(t) : undefined;
    if (!uri) await player.load(t.path, false);
    else if (spotifyReady()) await player.loadSpotify(uri, t.title, t.duration ?? null, false);
    media.setTrack(current()!).catch(() => {});
    renderNowPlaying();
  }
}

main();
