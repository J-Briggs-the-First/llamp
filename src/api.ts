// Thin typed wrapper over the Rust core.
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type PlayState = "stopped" | "playing" | "paused";

export interface Track {
  path: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  trackNo?: number | null;
  duration?: number | null;
  bitrate?: number | null;
  sampleRate?: number | null;
  format?: string | null;
  /** "spotify" for imported tracks with no local file (path is a spotify: URI). */
  source?: "spotify";
  /** Listed in a playlist but not on this computer: shown greyed out until found. */
  missing?: boolean;
  /** The Spotify track this entry came from, kept after it is matched to a local file. */
  spotifyUri?: string;
  /** Album art address on Spotify, for songs with no local file. */
  image?: string | null;
}

export interface Frame {
  state: PlayState;
  position: number;
  duration: number | null;
  path: string | null;
  /** Channels in the source file (1 = mono), when known. */
  channels?: number | null;
  spectrum: number[];
  wave: number[];
}

export interface EqSettings {
  enabled: boolean;
  preamp: number;
  gains: number[];
}

export const player = {
  load: (path: string, autoplay = true) => invoke<void>("player_load", { path, autoplay }),
  /** Plays a song through the Spotify app; the other controls then apply to it. */
  loadSpotify: (uri: string, title: string, duration: number | null, autoplay = true) => invoke<void>("player_load_spotify", { uri, title, duration, autoplay }),
  play: () => invoke<void>("player_play"),
  pause: () => invoke<void>("player_pause"),
  stop: () => invoke<void>("player_stop"),
  seek: (seconds: number) => invoke<void>("player_seek", { seconds }),
  setVolume: (volume: number) => invoke<void>("player_set_volume", { volume }),
  /** -1 is left only, 0 centre, 1 right only. */
  setBalance: (balance: number) => invoke<void>("player_set_balance", { balance }),
  setEq: (eq: EqSettings) => invoke<void>("player_set_eq", { eq }),
  onFrame: (cb: (f: Frame) => void): Promise<UnlistenFn> => listen<Frame>("player://frame", (e) => cb(e.payload)),
  onEnded: (cb: () => void): Promise<UnlistenFn> => listen("player://ended", () => cb()),
  /** Something the person should know that isn't a failed song. */
  onNotice: (cb: (msg: string) => void): Promise<UnlistenFn> => listen<string>("player://notice", (e) => cb(e.payload)),
  onSpotify: (cb: (d: { uri: string; image: string | null; device: string | null }) => void): Promise<UnlistenFn> =>
    listen<{ uri: string; image: string | null; device: string | null }>("player://spotify", (e) => cb(e.payload)),
  onError: (cb: (msg: string) => void): Promise<UnlistenFn> => listen<string>("player://error", (e) => cb(e.payload)),
};

export type MediaControl =
  | { action: "play" | "pause" | "toggle" | "next" | "previous" | "stop" }
  | { action: "seekBy"; seconds: number }
  | { action: "setPosition"; seconds: number }
  | { action: "setVolume"; volume: number };

/** System media controls (MPRIS on Linux, the media flyout on Windows). */
export const media = {
  setTrack: (t: Track) =>
    invoke<void>("media_set_track", { title: t.title, artist: t.artist ?? null, album: t.album ?? null, duration: t.duration ?? null, path: t.path }),
  setVolume: (volume: number) => invoke<void>("media_set_volume", { volume }),
  onControl: (cb: (c: MediaControl) => void): Promise<UnlistenFn> => listen<MediaControl>("media://control", (e) => cb(e.payload)),
};

export interface ImportProgress {
  phase: "scanning" | "reading";
  done: number;
  total: number;
}

export const library = {
  scanBulk: (paths: string[]) => invoke<string[]>("library_scan_bulk", { paths }),
  readMetaBulk: (paths: string[]) => invoke<Track[]>("library_read_meta_bulk", { paths }),
  cancel: () => invoke<void>("library_cancel"),
  gone: (paths: string[]) => invoke<string[]>("library_gone", { paths }),
  onProgress: (cb: (p: ImportProgress) => void): Promise<UnlistenFn> => listen<ImportProgress>("library://progress", (e) => cb(e.payload)),
  /** URL that serves a track's cover art straight from disk (404 when it has none). */
  coverUrl: (path: string) => convertFileSrc(path, "cover"),
  scan: (paths: string[]) => invoke<string[]>("library_scan", { paths }),
  readMeta: (paths: string[]) => invoke<Track[]>("library_read_meta", { paths }),
  cover: (path: string) => invoke<string | null>("library_cover", { path }),
  /** A picture file as a data URL. Rejects anything that is not a picture. */
  readImage: (path: string) => invoke<string>("image_read", { path }),
  startupPaths: () => invoke<string[]>("startup_paths"),
};

export const AUDIO_EXTS = ["mp3", "flac", "ogg", "oga", "opus", "wav", "m4a", "aac", "mp4", "aiff", "aif", "caf", "mka", "webm"];

export const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

export interface ImportedPlaylist {
  name: string;
  paths: string[];
  missing: string[];
  entries: { path: string; exists: boolean; title?: string | null; artist?: string | null; duration?: number | null }[];
}

export const playlists = {
  import: (path: string) => invoke<ImportedPlaylist>("playlist_import", { path }),
  export: (path: string, name: string, tracks: { path: string; title: string; artist?: string | null; duration?: number | null }[]) =>
    invoke<void>("playlist_export", { path, name, tracks }),
};

export const PLAYLIST_EXTS = ["m3u", "m3u8", "pls", "xspf"];

export interface SpotifyStatus {
  connected: boolean;
  /** Signed in with permission to control playback (older sign-ins lack it). */
  canPlay: boolean;
  user: string | null;
  clientId: string;
  redirectUri: string;
}
export interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: string;
  total: number;
  image: string | null;
}
export interface SpotifyTrack {
  uri: string;
  title: string;
  artist: string | null;
  album: string | null;
  duration: number | null;
  trackNo: number | null;
  image: string | null;
}

export const spotify = {
  status: () => invoke<SpotifyStatus>("spotify_status"),
  connect: (clientId: string) => invoke<SpotifyStatus>("spotify_connect", { clientId }),
  disconnect: () => invoke<void>("spotify_disconnect"),
  playlists: () => invoke<SpotifyPlaylist[]>("spotify_playlists"),
  tracks: (id: string) => invoke<SpotifyTrack[]>("spotify_playlist_tracks", { id }),
  search: (title: string, artist: string) => invoke<SpotifyTrack[]>("spotify_search", { title, artist }),
  open: (uri: string) => invoke<void>("spotify_open", { uri }),
};

/** Playlists, library, history and queue: kept in a file, not browser storage. */
export const stateFile = {
  load: () => invoke<string | null>("state_load"),
  save: (json: string) => invoke<void>("state_save", { json }),
};
