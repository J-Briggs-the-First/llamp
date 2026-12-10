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

export const library = {
  scan: (paths: string[]) => invoke<string[]>("library_scan", { paths }),
  readMeta: (paths: string[]) => invoke<Track[]>("library_read_meta", { paths }),
  cover: (path: string) => invoke<string | null>("library_cover", { path }),
  startupPaths: () => invoke<string[]>("startup_paths"),
};

export const AUDIO_EXTS = ["mp3", "flac", "ogg", "oga", "opus", "wav", "m4a", "aac", "mp4", "aiff", "aif", "caf", "mka", "webm"];
