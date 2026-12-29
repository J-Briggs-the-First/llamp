// Thin typed wrapper over the Rust core.
import { invoke } from "@tauri-apps/api/core";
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
  /** "spotify" for imported tracks with no local file (path is a spotify: URI). */
  source?: "spotify";
}

export interface Frame {
  state: PlayState;
  position: number;
  duration: number | null;
  path: string | null;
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
  play: () => invoke<void>("player_play"),
  pause: () => invoke<void>("player_pause"),
  stop: () => invoke<void>("player_stop"),
  seek: (seconds: number) => invoke<void>("player_seek", { seconds }),
  setVolume: (volume: number) => invoke<void>("player_set_volume", { volume }),
  setEq: (eq: EqSettings) => invoke<void>("player_set_eq", { eq }),
  onFrame: (cb: (f: Frame) => void): Promise<UnlistenFn> => listen<Frame>("player://frame", (e) => cb(e.payload)),
  onEnded: (cb: () => void): Promise<UnlistenFn> => listen("player://ended", () => cb()),
  onError: (cb: (msg: string) => void): Promise<UnlistenFn> => listen<string>("player://error", (e) => cb(e.payload)),
};

export type MediaControl =
  | { action: "play" | "pause" | "toggle" | "next" | "previous" | "stop" }
  | { action: "seekBy"; seconds: number }
  | { action: "setPosition"; seconds: number }
  | { action: "setVolume"; volume: number };

/** System media controls (MPRIS on Linux). */
export const media = {
  setTrack: (t: Track) =>
    invoke<void>("media_set_track", { title: t.title, artist: t.artist ?? null, album: t.album ?? null, duration: t.duration ?? null, path: t.path }),
  setVolume: (volume: number) => invoke<void>("media_set_volume", { volume }),
  onControl: (cb: (c: MediaControl) => void): Promise<UnlistenFn> => listen<MediaControl>("media://control", (e) => cb(e.payload)),
};

export const library = {
  scan: (paths: string[]) => invoke<string[]>("library_scan", { paths }),
  readMeta: (paths: string[]) => invoke<Track[]>("library_read_meta", { paths }),
  cover: (path: string) => invoke<string | null>("library_cover", { path }),
  startupPaths: () => invoke<string[]>("startup_paths"),
};

export const AUDIO_EXTS = ["mp3", "flac", "ogg", "oga", "opus", "wav", "m4a", "aac", "mp4", "aiff", "aif", "caf", "mka", "webm"];

export interface ImportedPlaylist {
  name: string;
  paths: string[];
  missing: string[];
}

export const playlists = {
  import: (path: string) => invoke<ImportedPlaylist>("playlist_import", { path }),
  export: (path: string, name: string, tracks: { path: string; title: string; artist?: string | null; duration?: number | null }[]) =>
    invoke<void>("playlist_export", { path, name, tracks }),
};

export const PLAYLIST_EXTS = ["m3u", "m3u8", "pls", "xspf"];

export interface SpotifyStatus {
  connected: boolean;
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
}

export const spotify = {
  status: () => invoke<SpotifyStatus>("spotify_status"),
  connect: (clientId: string) => invoke<SpotifyStatus>("spotify_connect", { clientId }),
  disconnect: () => invoke<void>("spotify_disconnect"),
  playlists: () => invoke<SpotifyPlaylist[]>("spotify_playlists"),
  tracks: (id: string) => invoke<SpotifyTrack[]>("spotify_playlist_tracks", { id }),
  open: (uri: string) => invoke<void>("spotify_open", { uri }),
};
