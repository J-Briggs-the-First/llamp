/// <reference types="vite/client" />
// Throwback skin: main window, equalizer and playlist stacked in one small
// window. This file owns layout, input and drawing order; art.ts draws the
// pixels and main.ts supplies the player through ClassicHost.

import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import type { EqSettings, Frame, PlayState, Track } from "../api";
import * as A from "./art";
import { canShow, fold, text, textWidth } from "./font";
import "./classic.css";

export type ClassicViz = "bars" | "scope" | "off";
type Win = "main" | "eq" | "pl";

export interface ClassicConfig {
  /** Window size: 1 is the original pixel size. */
  scale: 1 | 2 | 3;
  eq: boolean;
  pl: boolean;
  shade: Record<Win, boolean>;
  /** Playlist height in classic pixels: 116 plus steps of 29. */
  plH: number;
  onTop: boolean;
  viz: ClassicViz;
  balance: number;
  /** AUTO: recall the equalizer saved for each song. */
  auto: boolean;
  songEq: Record<string, { preamp: number; gains: number[] }>;
  /** Size of the modern window, restored when switching back. */
  modern: { w: number; h: number } | null;
}
export const classicDefaults = (): ClassicConfig => ({
  scale: 2,
  eq: true,
  pl: true,
  shade: { main: false, eq: false, pl: false },
  plH: window.screen.availHeight < 860 ? 116 : 174,
  onTop: false,
  viz: "bars",
  balance: 0,
  auto: false,
  songEq: {},
  modern: null,
});

export interface Row {
  t: Track;
  /** Position in the view, used by every host call. */
  i: number;
}
/** A group's heading in a grouped list. */
export interface Heading {
  key: string;
  name: string;
  count: number;
  duration: number;
  folded: boolean;
  /** The song being played is in this group. */
  current: boolean;
  first: Row;
}
/** One line of the list: a heading, or a song and its number. */
export type Line = { head: Heading; t?: undefined; i?: undefined; n?: undefined } | (Row & { n: number; head?: undefined });
export type Command =
  | "prev" | "play" | "pause" | "stop" | "next" | "addFiles" | "addFolder" | "shuffle" | "repeat" | "time" | "settings" | "modern" | "close" | "minimize"
  | "removeSelected" | "crop" | "clear" | "dupes" | "selectAll" | "selectNone" | "invert" | "findMissing" | "newPlaylist" | "savePlaylist" | "loadPlaylist" | "saveEqPreset";

export interface ClassicHost {
  cfg: ClassicConfig;
  save(): void;
  run(c: Command): void;
  current(): Track | undefined;
  toggles(): { shuffle: boolean; repeat: "off" | "all" | "one"; remaining: boolean; volume: number };
  eq(): EqSettings & { preset: string };
  setVolume(v: number): void;
  setBalance(v: number): void;
  seek(seconds: number): void;
  setEqOn(on: boolean): void;
  setBand(i: number, v: number): void;
  setEq(preamp: number, gains: number[], preset: string): void;
  presets(): { name: string; gains: number[]; custom: boolean }[];
  bands: string[];
  /** Every song in the view, including those in folded groups. */
  rows(): Row[];
  /** The list as shown. */
  lines(): Line[];
  /** The active grouping, "none", or null where songs can't be grouped. */
  grouping(): string | null;
  groupChoices(): { by: string; label: string }[];
  setGrouping(by: string | null): void;
  toggleGroup(key: string): void;
  foldAll(folded: boolean): void;
  selection(): Set<number>;
  select(i: number, e: MouseEvent): void;
  playRow(i: number): void;
  canReorder(): boolean;
  move(from: number, to: number): void;
  views(): { key: string; name: string; group: "library" | "playlists"; active: boolean }[];
  openView(key: string): void;
  sortBy(key: "title" | "artist" | "album" | "duration" | "file" | null): void;
  rowMenu(i: number): MenuItems;
  search(q: string): void;
  isPlaying(t: Track): boolean;
  isUnavailable(t: Track): boolean;
}
export type MenuItems = NonNullable<MenuOptions["items"]>;

const DOUBLE_MS = 400;
const SEP = { item: "Separator" } as const;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const mmss = (s: number) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
};
export const trackLabel = (t: Track) => (t.artist ? `${t.artist} - ${t.title}` : t.title);

interface HitOpts {
  key?: string;
  click?: (e: MouseEvent) => void;
  /** Slider: called with the pointer position in classic pixels from the area's corner. */
  drag?: (x: number, y: number, phase: "down" | "move" | "up") => void;
  dbl?: () => void;
  wheel?: (dir: 1 | -1) => void;
}

interface Pane {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  full: HTMLElement;
  strip: HTMLElement;
}

export class ClassicSkin {
  active = false;
  private root = document.createElement("div");
  private panes = {} as Record<Win, Pane>;
  private bodies = new Map<string, HTMLCanvasElement>();
  private dirty = new Set<Win>(["main", "eq", "pl"]);
  private pressed: string | null = null;
  private hover: string | null = null;
  /** The window was just moved, so the browser may miss the next press (see constructor). */
  private pressLost = false;
  private focused = document.hasFocus();
  private raf = 0;
  private win = getCurrentWindow();
  private resizing: Promise<void> = Promise.resolve();
  private menu: Menu | null = null;
  private stack: HTMLElement | null = null;

  // Live playback
  private state: PlayState = "stopped";
  private pos = 0;
  private dur = 0;
  private channels: number | null = null;
  private bars = new Float32Array(19);
  private peaks = new Float32Array(19);
  private hold = new Uint8Array(19);
  private wave: number[] = [];
  private seekTo: number | null = null;
  private lastSecond = -1;

  // Song title display
  private flashText = "";
  private flashUntil = 0;
  private mqOffset = 0;
  private mqLast = 0;
  private mqKey = "";
  private mqEl!: HTMLElement;

  // Playlist
  private list!: HTMLElement;
  private jump!: HTMLInputElement;
  private top = 0;
  private dropAt = -1;
  private songPath: string | null = null;
  private baseEq: { preamp: number; gains: number[]; preset: string } | null = null;

  constructor(private host: ClassicHost) {
    this.root.id = "classic";
    this.root.hidden = true;
    document.body.append(this.root);
    this.buildMain();
    this.buildEq();
    this.buildPl();
    addEventListener("focus", () => this.setFocus(true));
    addEventListener("blur", () => this.setFocus(false));
    // WebKitGTK never sees the button come up after a window move, so it reports the next press
    // as a move plus a mousedown. Turn that mousedown back into the pointerdown it should be.
    addEventListener("mousedown", (e) => {
      if (!this.pressLost || e.button !== 0) return;
      const { clientX, clientY, screenX, screenY, ctrlKey, shiftKey } = e;
      e.target?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, clientX, clientY, screenX, screenY, ctrlKey, shiftKey }));
    }, true);
    addEventListener("pointerdown", (e) => {
      this.pressLost = false;
      if (this.stack && !this.stack.contains(e.target as Node)) this.closeStack();
    }, true);
    // Settings and other dialogs need more room than the player: grow while one is open.
    const watch = new MutationObserver(() => this.active && this.fit());
    document.querySelectorAll(".modal").forEach((m) => watch.observe(m, { attributes: true, attributeFilter: ["hidden"] }));
  }

  // -------------------------------------------------------------------------
  // Switching on and off, window size
  // -------------------------------------------------------------------------

  async enter(startup = false) {
    if (this.active) return;
    this.active = true;
    document.body.classList.add("classic");
    this.root.hidden = false;
    this.host.setBalance(this.host.cfg.balance);
    if (!startup) {
      try {
        if (await this.win.isMaximized()) await this.win.unmaximize();
        else {
          const s = (await this.win.innerSize()).toLogical(await this.win.scaleFactor());
          this.host.cfg.modern = { w: Math.round(s.width), h: Math.round(s.height) };
        }
      } catch (e) {
        console.error("window size", e);
      }
    }
    this.refresh();
    await this.fit();
    if (startup) await this.win.center().catch(() => {});
    if (this.host.cfg.onTop) this.win.setAlwaysOnTop(true).catch(() => {});
    this.raf = requestAnimationFrame(this.loop);
  }

  async exit() {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.closeStack();
    this.endSearch();
    this.restoreEq();
    this.songPath = null;
    this.host.setBalance(0);
    document.body.classList.remove("classic");
    this.root.hidden = true;
    this.win.setAlwaysOnTop(false).catch(() => {});
    const { w, h } = this.host.cfg.modern ?? { w: 1320, h: 860 };
    await this.resize(Math.max(960, w), Math.max(640, h), 960, 640, false);
  }

  private height(w: Win) {
    const { cfg } = this.host;
    if (w === "eq" && !cfg.eq) return 0;
    if (w === "pl" && !cfg.pl) return 0;
    return cfg.shade[w] ? A.SHADE_H : w === "pl" ? cfg.plH : A.H;
  }

  /** Lays out the panes and makes the real window exactly as big as they are. */
  private fit(): Promise<void> {
    const { cfg } = this.host;
    const s = cfg.scale;
    this.root.style.setProperty("--s", String(s));
    for (const w of ["main", "eq", "pl"] as Win[]) {
      const h = this.height(w);
      const p = this.panes[w];
      p.el.hidden = !h;
      if (!h) continue;
      p.el.style.height = `${h * s}px`;
      if (p.canvas.height !== h) p.canvas.height = h;
      p.full.hidden = cfg.shade[w];
      p.strip.hidden = !cfg.shade[w];
      this.dirty.add(w);
    }
    this.layoutPl();
    const width = A.W * s;
    const height = (this.height("main") + this.height("eq") + this.height("pl")) * s;
    if (document.querySelector(".modal:not([hidden])")) return this.resize(Math.max(width, 820), Math.max(height, 640), 0, 0, false);
    return this.resize(width, height, 0, 0, true);
  }

  private resize(w: number, h: number, minW: number, minH: number, fixed: boolean) {
    this.resizing = this.resizing.then(async () => {
      try {
        await this.win.setMinSize(null);
        await this.win.setMaxSize(null);
        await this.win.setSize(new LogicalSize(w, h));
        if (fixed) {
          await this.win.setMinSize(new LogicalSize(w, h));
          await this.win.setMaxSize(new LogicalSize(w, h));
        } else if (minW) await this.win.setMinSize(new LogicalSize(minW, minH));
      } catch (e) {
        console.error("window resize", e);
      }
    });
    return this.resizing;
  }

  private setFocus(on: boolean) {
    this.focused = on;
    this.dirty.add("main").add("eq").add("pl");
  }

  // -------------------------------------------------------------------------
  // Building blocks
  // -------------------------------------------------------------------------

  private pane(w: Win, label: string): Pane {
    const el = document.createElement("section");
    el.className = `cw cw-${w}`;
    el.setAttribute("aria-label", label);
    const canvas = document.createElement("canvas");
    canvas.width = A.W;
    canvas.height = A.H;
    const full = document.createElement("div");
    const strip = document.createElement("div");
    full.className = strip.className = "cl-layer";
    // Any bare part of the player drags the window; double-clicking a title rolls it up.
    // The drag starts on the first movement, so the system's window move can't eat a double click.
    let from: { x: number; y: number } | null = null;
    let lastDown = 0;
    el.addEventListener("pointerdown", (e) => {
      from = null;
      if (e.button !== 0 || (e.target as HTMLElement).closest(".hit, .cl-list, .cl-stack, input")) return;
      const y = (e.clientY - el.getBoundingClientRect().top) / this.host.cfg.scale;
      if (y < A.SHADE_H && e.timeStamp - lastDown < DOUBLE_MS) {
        lastDown = 0;
        return this.toggleShade(w);
      }
      lastDown = e.timeStamp;
      if (w !== "pl" || y < A.PL_TOP) from = { x: e.screenX, y: e.screenY };
    });
    el.addEventListener("pointermove", (e) => {
      if (!from) return;
      if (!(e.buttons & 1)) return void (from = null);
      if (Math.abs(e.screenX - from.x) + Math.abs(e.screenY - from.y) < 4) return;
      from = null;
      lastDown = 0;
      this.pressLost = true;
      this.win.startDragging().catch(() => {});
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!(e.target as HTMLElement).closest(".cl-list")) this.mainMenu();
    });
    el.append(canvas, full, strip);
    this.root.append(el);
    return (this.panes[w] = { el, canvas, ctx: canvas.getContext("2d")!, full, strip });
  }

  /** A transparent, labelled control over the artwork. */
  private hit(w: Win, parent: HTMLElement, x: number, y: number, wd: number, ht: number, label: string, o: HitOpts) {
    const b = document.createElement("button");
    const key = o.key ? `${w}:${o.key}` : null;
    b.className = "hit";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.style.cssText = `--x:${x};--y:${y};--w:${wd};--h:${ht}`;
    const at = (e: PointerEvent) => {
      const r = b.getBoundingClientRect();
      const s = this.host.cfg.scale;
      return [(e.clientX - r.left) / s, (e.clientY - r.top) / s] as const;
    };
    const press = (on: boolean) => {
      this.pressed = on ? key : null;
      this.dirty.add(w);
    };
    b.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      press(true);
      if (o.drag) {
        b.setPointerCapture(e.pointerId);
        o.drag(...at(e), "down");
      }
    });
    if (o.drag) {
      b.addEventListener("pointermove", (e) => b.hasPointerCapture(e.pointerId) && o.drag!(...at(e), "move"));
      const up = (e: PointerEvent) => {
        if (this.pressed === key) o.drag!(...at(e), "up");
        press(false);
      };
      b.addEventListener("pointerup", up);
      b.addEventListener("pointercancel", up);
    } else {
      b.addEventListener("pointerup", () => press(false));
      b.addEventListener("pointerleave", () => this.pressed === key && press(false));
    }
    // Keep focus off the button so Space, Enter and the letter keys stay player shortcuts...
    b.addEventListener("mousedown", (e) => e.preventDefault());
    // ...but let keyboard users who tab to it press it normally.
    b.addEventListener("keydown", (e) => (e.key === " " || e.key === "Enter") && e.stopPropagation());
    if (o.click) b.addEventListener("click", o.click);
    if (o.dbl) b.addEventListener("dblclick", o.dbl);
    if (o.wheel)
      b.addEventListener("wheel", (e) => {
        e.preventDefault();
        o.wheel!(e.deltaY < 0 ? 1 : -1);
      });
    parent.append(b);
    return b;
  }

  private body(key: string, h: number, paint: (c: CanvasRenderingContext2D) => void) {
    let b = this.bodies.get(key);
    if (!b) {
      b = document.createElement("canvas");
      b.width = A.W;
      b.height = h;
      paint(b.getContext("2d")!);
      this.bodies.set(key, b);
    }
    return b;
  }
  private down = (key: string) => this.pressed === key;

  private async popup(items: MenuItems) {
    this.pressed = null;
    try {
      await this.menu?.close();
      this.menu = await Menu.new({ items });
      await this.menu.popup();
    } catch (e) {
      console.error("menu", e);
    }
  }

  // -------------------------------------------------------------------------
  // Main window
  // -------------------------------------------------------------------------

  private volumeDrag = (x: number, _y: number, phase: string, w = 68) => {
    if (phase === "up") return this.unflash();
    const v = clamp((x - 7) / (w - 14), 0, 1);
    this.host.setVolume(v);
    this.flash(`Volume: ${Math.round(v * 100)}%`);
  };
  private balanceDrag = (x: number, _y: number, phase: string, w = 38) => {
    if (phase === "up") return this.unflash();
    let v = clamp(((x - 7) / (w - 14)) * 2 - 1, -1, 1);
    if (Math.abs(v) < 0.15) v = 0;
    this.setBalance(v);
  };
  private setBalance(v: number) {
    this.host.cfg.balance = v;
    this.host.setBalance(v);
    this.host.save();
    this.flash(v ? `Balance: ${Math.round(Math.abs(v) * 100)}% ${v < 0 ? "left" : "right"}` : "Balance: center");
    this.dirty.add("main").add("eq");
  }
  private seekDrag = (x: number, phase: string, w: number, knob: number) => {
    if (!this.dur) return;
    if (phase === "up") {
      if (this.seekTo != null) this.host.seek(this.seekTo * this.dur);
      this.pos = (this.seekTo ?? 0) * this.dur;
      this.seekTo = null;
      return this.unflash();
    }
    this.seekTo = clamp((x - knob / 2) / (w - knob), 0, 1);
    this.flash(`Seek to: ${mmss(this.seekTo * this.dur)}/${mmss(this.dur)} (${Math.round(this.seekTo * 100)}%)`);
  };

  private buildMain() {
    const run = (c: Command) => () => this.host.run(c);
    const p = this.pane("main", "Player");
    const { full, strip } = p;
    for (const layer of [full, strip]) {
      this.hit("main", layer, 6, 3, 9, 9, "Menu", { key: "menu", click: () => this.mainMenu() });
      this.hit("main", layer, 244, 3, 9, 9, "Minimize", { key: "min", click: run("minimize") });
      this.hit("main", layer, 254, 3, 9, 9, "Roll up / unroll", { key: "shade", click: () => this.toggleShade("main") });
      this.hit("main", layer, 264, 3, 9, 9, "Close", { key: "close", click: run("close") });
    }
    const labels: Record<A.Transport, [string, Command]> = {
      prev: ["Previous (Z)", "prev"], play: ["Play (X)", "play"], pause: ["Pause (C)", "pause"],
      stop: ["Stop (V)", "stop"], next: ["Next (B)", "next"], eject: ["Add files (L)", "addFiles"],
    };
    for (const [k, x, y, w, h] of A.TRANSPORT) this.hit("main", full, x, y, w, h, labels[k][0], { key: k, click: run(labels[k][1]) });
    for (const [k, x, w] of A.SHADE_BTN) this.hit("main", strip, x, 2, w, 10, labels[k][0], { key: k, click: run(labels[k][1]) });

    const clutter: [string, string, () => void][] = [
      ["O", "Options", () => this.mainMenu()],
      ["A", "Always on top", () => this.toggleOnTop()],
      ["I", "Song information", () => this.songInfo()],
      ["D", "Double size (Ctrl+D)", () => this.setScale(this.host.cfg.scale === 1 ? 2 : 1)],
      ["V", "Visualization", () => this.popup(this.vizMenu())],
    ];
    clutter.forEach(([k, label, click], i) => {
      const b = this.hit("main", full, 10, 23 + i * 8, 9, 8, label, { click });
      b.addEventListener("pointerenter", () => ((this.hover = k), this.dirty.add("main")));
      b.addEventListener("pointerleave", () => ((this.hover = null), this.dirty.add("main")));
    });
    this.hit("main", full, 36, 26, 63, 13, "Elapsed / remaining time", { click: run("time") });
    this.hit("main", strip, 125, 3, 37, 8, "Elapsed / remaining time", { click: run("time") });
    this.hit("main", full, 24, 43, 76, 16, "Visualizer: click to change", { click: () => this.cycleViz() });
    const volWheel = (d: 1 | -1) => {
      this.host.setVolume(clamp(this.host.toggles().volume + d * 0.05, 0, 1));
      this.flash(`Volume: ${Math.round(this.host.toggles().volume * 100)}%`, 900);
    };
    this.hit("main", full, 107, 57, 68, 13, "Volume", { key: "vol", drag: this.volumeDrag, wheel: volWheel });
    this.hit("main", full, 177, 57, 38, 13, "Balance (double-click to centre)", { key: "bal", drag: this.balanceDrag, dbl: () => this.setBalance(0) });
    this.hit("main", full, 219, 58, 23, 12, "Equalizer (E)", { key: "eq", click: () => this.togglePane("eq") });
    this.hit("main", full, 242, 58, 23, 12, "Playlist", { key: "pl", click: () => this.togglePane("pl") });
    this.hit("main", full, 16, 72, 248, 10, "Seek", { key: "seek", drag: (x, _y, ph) => this.seekDrag(x, ph, 248, 29) });
    this.hit("main", strip, 226, 3, 16, 8, "Seek", { key: "seek", drag: (x, _y, ph) => this.seekDrag(x, ph, 16, 3) });
    this.hit("main", full, 164, 89, 47, 15, "Shuffle (S)", { key: "shuffle", click: run("shuffle") });
    this.hit("main", full, 211, 89, 28, 15, "Repeat: off, all, one (R)", { key: "repeat", click: run("repeat") });
    this.hit("main", full, 253, 91, 14, 15, "Settings", { click: run("settings") });
    // Titles in scripts the bitmap font can't draw use a real font here.
    this.mqEl = document.createElement("div");
    this.mqEl.className = "cl-mq";
    this.mqEl.innerHTML = "<span></span>";
    full.append(this.mqEl);
  }

  private cycleViz() {
    const order: ClassicViz[] = ["bars", "scope", "off"];
    this.setViz(order[(order.indexOf(this.host.cfg.viz) + 1) % 3]);
  }
  private setViz(v: ClassicViz) {
    this.host.cfg.viz = v;
    this.host.save();
    this.dirty.add("main");
  }
  private toggleOnTop() {
    const on = (this.host.cfg.onTop = !this.host.cfg.onTop);
    this.win.setAlwaysOnTop(on).catch(() => {});
    this.host.save();
    this.flash(on ? "Always on top: on" : "Always on top: off", 1500);
    this.dirty.add("main");
  }
  setScale(s: 1 | 2 | 3) {
    this.host.cfg.scale = s;
    this.host.save();
    if (this.active) this.fit();
  }
  private songInfo() {
    const t = this.host.current();
    if (!t) return this.flash("No song loaded", 1500);
    const bits = [t.format, t.bitrate ? `${t.bitrate} kbps` : "", t.sampleRate ? `${t.sampleRate} Hz` : ""].filter(Boolean).join(", ");
    const line = (k: string, v?: string | null) => (v ? [{ text: `${k}: ${v}`, enabled: false }] : []);
    this.popup([...line("Title", t.title), ...line("Artist", t.artist), ...line("Album", t.album), ...line("Quality", bits), ...line("File", t.path)]);
  }
  togglePane(w: "eq" | "pl") {
    this.host.cfg[w] = !this.host.cfg[w];
    this.host.save();
    this.closeStack();
    this.fit();
  }
  private toggleShade(w: Win) {
    this.host.cfg.shade[w] = !this.host.cfg.shade[w];
    this.host.save();
    this.closeStack();
    this.fit();
  }

  private vizMenu(): MenuItems {
    const v = this.host.cfg.viz;
    return ([["bars", "Spectrum analyzer"], ["scope", "Oscilloscope"], ["off", "Off"]] as [ClassicViz, string][]).map(([k, l]) => ({ text: l, checked: v === k, action: () => this.setViz(k) }));
  }
  private viewItems(): MenuItems {
    const views = this.host.views();
    const item = (v: (typeof views)[number]) => ({ text: v.name.replace(/&/g, "&&"), checked: v.active, action: () => this.host.openView(v.key) });
    return [...views.filter((v) => v.group === "library").map(item), SEP, ...views.filter((v) => v.group === "playlists").map(item)];
  }
  private mainMenu() {
    const { cfg } = this.host;
    const run = (c: Command) => () => this.host.run(c);
    this.popup([
      { text: "Add files…", action: run("addFiles") },
      { text: "Add folder…", action: run("addFolder") },
      { text: "Open playlist", items: this.viewItems() },
      SEP,
      { text: "Equalizer", checked: cfg.eq, action: () => this.togglePane("eq") },
      { text: "Playlist", checked: cfg.pl, action: () => this.togglePane("pl") },
      { text: "Visualization", items: this.vizMenu() },
      { text: "Size", items: ([[1, "Original"], [2, "Double"], [3, "Triple"]] as [1 | 2 | 3, string][]).map(([s, l]) => ({ text: l, checked: cfg.scale === s, action: () => this.setScale(s) })) },
      { text: "Always on top", checked: cfg.onTop, action: () => this.toggleOnTop() },
      SEP,
      { text: "Settings…", action: run("settings") },
      { text: "Switch to the modern skin", action: run("modern") },
      SEP,
      { text: "Exit", action: run("close") },
    ]);
  }

  // -------------------------------------------------------------------------
  // Equalizer
  // -------------------------------------------------------------------------

  private buildEq() {
    const { full, strip } = this.pane("eq", "Equalizer");
    for (const layer of [full, strip]) {
      this.hit("eq", layer, 254, 3, 9, 9, "Roll up / unroll", { key: "shade", click: () => this.toggleShade("eq") });
      this.hit("eq", layer, 264, 3, 9, 9, "Close equalizer", { key: "close", click: () => this.togglePane("eq") });
    }
    this.hit("eq", full, 14, 18, 26, 12, "Equalizer on / off", { key: "on", click: () => this.host.setEqOn(!this.host.eq().enabled) });
    this.hit("eq", full, 40, 18, 33, 12, "Auto: recall the equalizer saved for each song", { key: "auto", click: () => this.toggleAuto() });
    this.hit("eq", full, 217, 18, 44, 12, "Presets", { key: "presets", click: () => this.presetMenu() });
    for (let i = -1; i < 10; i++) {
      const name = i < 0 ? "Preamp" : `${this.host.bands[i]}Hz`;
      const set = (v: number) => {
        this.host.setBand(i, v);
        this.flash(`EQ: ${name} ${v > 0 ? "+" : ""}${v.toFixed(1)} dB`, 1200);
        this.dirty.add("eq");
      };
      const val = () => (i < 0 ? this.host.eq().preamp : this.host.eq().gains[i]);
      this.hit("eq", full, A.EQ_X(i), A.EQ_Y, 14, A.EQ_H, `${name} (double-click for 0 dB)`, {
        key: `b${i}`,
        drag: (_x, y, ph) => {
          if (ph === "up") return;
          const v = Math.round(clamp(12 - ((y - 6.5) / (A.EQ_H - 13)) * 24, -12, 12) * 2) / 2;
          set(Math.abs(v) < 0.6 ? 0 : v);
        },
        dbl: () => set(0),
        wheel: (d) => set(clamp(val() + d, -12, 12)),
      });
    }
    this.hit("eq", strip, 110, 3, 76, 8, "Volume", { key: "vol", drag: (x, y, ph) => this.volumeDrag(x + 5, y, ph, 86) });
    this.hit("eq", strip, 190, 3, 54, 8, "Balance", { key: "bal", drag: (x, y, ph) => this.balanceDrag(x + 5, y, ph, 64), dbl: () => this.setBalance(0) });
  }

  private presetMenu() {
    const { cfg } = this.host;
    const now = this.host.eq().preset;
    const t = this.host.current();
    const all = this.host.presets();
    const item = (p: (typeof all)[number]) => ({ text: p.name.replace(/&/g, "&&"), checked: p.name === now, action: () => this.host.setEq(this.host.eq().preamp, p.gains, p.name) });
    const custom = all.filter((p) => p.custom).map(item);
    this.popup([
      { text: "Load", items: all.filter((p) => !p.custom).map(item) },
      ...(custom.length ? [{ text: "Saved", items: custom }] : []),
      SEP,
      { text: "Save as a preset", action: () => this.host.run("saveEqPreset") },
      {
        text: "Save for this song (used when AUTO is on)",
        enabled: !!t,
        action: () => {
          if (!t) return;
          const { preamp, gains } = this.host.eq();
          this.keepBase();
          cfg.songEq[t.path] = { preamp, gains: [...gains] };
          this.host.save();
          this.flash("Equalizer saved for this song", 1500);
        },
      },
      { text: "Forget this song’s equalizer", enabled: !!t && !!cfg.songEq[t.path], action: () => (t && delete cfg.songEq[t.path], this.restoreEq(), this.host.save()) },
    ]);
  }

  // AUTO: a song's own setting applies while it plays, then the usual one returns.
  private toggleAuto() {
    const { cfg } = this.host;
    cfg.auto = !cfg.auto;
    this.host.save();
    this.flash(`Auto-load song equalizer: ${cfg.auto ? "on" : "off"}`, 1500);
    if (cfg.auto) this.autoEq();
    else this.restoreEq();
    this.dirty.add("eq");
  }
  private keepBase() {
    const { preamp, gains, preset } = this.host.eq();
    this.baseEq ??= { preamp, gains: [...gains], preset };
  }
  private restoreEq() {
    const b = this.baseEq;
    this.baseEq = null;
    if (b) this.host.setEq(b.preamp, b.gains, b.preset);
  }
  private autoEq() {
    if (!this.host.cfg.auto) return;
    const own = this.host.cfg.songEq[this.host.current()?.path ?? ""];
    if (own) {
      this.keepBase();
      this.host.setEq(own.preamp, own.gains, "");
    } else this.restoreEq();
  }

  // -------------------------------------------------------------------------
  // Playlist
  // -------------------------------------------------------------------------

  private buildPl() {
    const { full, strip } = this.pane("pl", "Playlist");
    for (const layer of [full, strip]) {
      this.hit("pl", layer, 254, 3, 9, 9, "Roll up / unroll", { key: "shade", click: () => this.toggleShade("pl") });
      this.hit("pl", layer, 264, 3, 9, 9, "Close playlist", { key: "close", click: () => this.togglePane("pl") });
    }
    this.list = document.createElement("div");
    this.list.className = "cl-list";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", "Songs");
    full.append(this.list);
    this.jump = document.createElement("input");
    this.jump.type = "search";
    this.jump.className = "cl-jump";
    this.jump.placeholder = "Jump to song (Enter plays, Esc closes)";
    this.jump.setAttribute("aria-label", "Jump to song");
    this.jump.hidden = true;
    this.jump.addEventListener("input", () => {
      this.top = 0;
      this.host.search(this.jump.value.trim());
    });
    this.jump.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const r = this.host.rows()[0];
        if (r) this.host.playRow(r.i);
        this.endSearch();
      } else if (e.key === "Escape") this.endSearch();
      else return;
      e.stopPropagation();
    });
    full.append(this.jump);

    const rowAt = (e: MouseEvent) => {
      const k = this.top + Math.floor((e.clientY - this.list.getBoundingClientRect().top) / (this.rowH() * this.host.cfg.scale));
      return { k, line: this.host.lines()[k] as Line | undefined };
    };
    let from = -1;
    let startK = -1;
    let last = { i: -1, at: 0 };
    this.list.addEventListener("pointerdown", (e) => {
      const { k, line } = rowAt(e);
      if (line?.head) return e.button === 0 ? this.host.toggleGroup(line.head.key) : undefined;
      const row = line;
      if (!row) return e.button === 0 ? this.host.run("selectNone") : undefined;
      if (e.button === 2) {
        if (!this.host.selection().has(row.i)) this.host.select(row.i, e);
        return this.paintRows();
      }
      if (e.button !== 0) return;
      // Timed here: rows are redrawn between the two clicks, which would swallow a dblclick event.
      const twice = last.i === row.i && e.timeStamp - last.at < DOUBLE_MS;
      last = { i: row.i, at: twice ? 0 : e.timeStamp };
      if (twice) return this.host.playRow(row.i);
      // Pressing a row that is already selected keeps the group, so it can be dragged.
      if (!this.host.selection().has(row.i) || e.ctrlKey || e.shiftKey) this.host.select(row.i, e);
      this.paintRows();
      if (this.host.canReorder() && !e.ctrlKey && !e.shiftKey) {
        from = row.i;
        startK = k;
        this.list.setPointerCapture(e.pointerId);
      }
    });
    this.list.addEventListener("pointermove", (e) => {
      if (from < 0) return;
      const y = (e.clientY - this.list.getBoundingClientRect().top) / (this.rowH() * this.host.cfg.scale);
      if (y < 0) this.scrollTo(this.top - 1);
      else if (y > this.visible()) this.scrollTo(this.top + 1);
      const k = clamp(this.top + Math.round(y), 0, this.host.lines().length);
      const at = Math.floor(this.top + y) === startK ? -1 : k;
      if (at !== this.dropAt) (this.dropAt = at), this.paintRows();
    });
    const drop = (commit: boolean) => (e: PointerEvent) => {
      if (from < 0) return;
      const [f, at] = [from, this.dropAt];
      from = this.dropAt = -1;
      if (commit && at >= 0) this.host.move(f, at);
      else if (commit && this.host.selection().size > 1) this.host.select(f, e);
      this.paintRows();
    };
    this.list.addEventListener("pointerup", drop(true));
    this.list.addEventListener("pointercancel", drop(false));
    this.list.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const { line } = rowAt(e);
      if (line) this.popup(line.head ? this.groupMenu() : this.host.rowMenu(line.i));
    });
    this.panes.pl.el.addEventListener("wheel", (e) => {
      if (this.host.cfg.shade.pl) return;
      e.preventDefault();
      this.scrollTo(this.top + (e.deltaY > 0 ? 3 : -3));
    });

    const bottom = document.createElement("div");
    bottom.className = "cl-bottom";
    full.append(bottom);
    const run = (c: Command) => () => this.host.run(c);
    type Item = [string[], string, () => void];
    const stacks: Record<A.PlMenu, [string, Item[]]> = {
      add: ["Add music", [
        [["ADD", "LIST"], "Load a playlist file", run("loadPlaylist")],
        [["ADD", "DIR"], "Add a folder", run("addFolder")],
        [["ADD", "FILE"], "Add files", run("addFiles")],
      ]],
      rem: ["Remove songs", [
        [["REM", "DUPE"], "Remove duplicates", run("dupes")],
        [["REM", "ALL"], "Clear the playlist", run("clear")],
        [["CROP"], "Remove everything except the selection", run("crop")],
        [["REM", "SEL"], "Remove the selected songs", run("removeSelected")],
      ]],
      sel: ["Select songs", [
        [["INV", "SEL"], "Invert the selection", run("invert")],
        [["SEL", "ZERO"], "Select none", run("selectNone")],
        [["SEL", "ALL"], "Select all", run("selectAll")],
      ]],
      misc: ["Sort and more", [
        [["SORT"], "Sort the list", () => this.sortMenu()],
        [["GROUP"], "Group the list by artist, album or letter", () => this.popup(this.groupMenu())],
        [["FIND"], "Jump to a song (J)", () => this.startSearch()],
        [["LOST"], "Find missing songs", run("findMissing")],
      ]],
      list: ["Playlists", [
        [["NEW", "LIST"], "New playlist", run("newPlaylist")],
        [["SAVE", "LIST"], "Save this playlist to a file", run("savePlaylist")],
        [["LOAD", "LIST"], "Load a playlist file", run("loadPlaylist")],
        [["PICK", "LIST"], "Switch to another playlist", () => this.popup(this.viewItems())],
      ]],
    };
    // y is measured from the top of the 38px bottom strip.
    for (const [k, x] of A.PL_BUTTONS) this.hit("pl", bottom, x, 8, 22, 18, stacks[k][0], { key: k, click: () => this.openStack(bottom, x, stacks[k][1]) });
    const mini: Record<A.Transport, Command> = { prev: "prev", play: "play", pause: "pause", stop: "stop", next: "next", eject: "addFiles" };
    for (const [k, x, w] of A.PL_MINI) this.hit("pl", bottom, x, 21, w, 10, { prev: "Previous", play: "Play", pause: "Pause", stop: "Stop", next: "Next", eject: "Add files" }[k], { click: run(mini[k]) });
    this.hit("pl", bottom, 188, 22, 35, 9, "Elapsed / remaining time", { click: run("time") });
    let grabY = 0;
    let grabH = 0;
    const grip = this.hit("pl", bottom, 255, 18, 20, 20, "Drag to resize the playlist", {});
    grip.classList.add("grip");
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
      grabY = e.screenY;
      grabH = this.host.cfg.plH;
    });
    grip.addEventListener("pointermove", (e) => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      const { cfg } = this.host;
      const room = window.screen.availHeight / cfg.scale - this.height("main") - this.height("eq");
      const steps = Math.round((grabH + (e.screenY - grabY) / cfg.scale - 116) / 29);
      const h = 116 + 29 * clamp(steps, 0, Math.max(0, Math.floor((room - 116) / 29)));
      if (h === cfg.plH) return;
      cfg.plH = h;
      this.host.save();
      this.fit();
    });
    const scroll = this.hit("pl", full, A.W - 16, A.PL_TOP, 10, 10, "Scroll", {
      key: "scroll",
      drag: (_x, y, ph) => {
        if (ph === "up") return;
        const track = this.host.cfg.plH - A.PL_TOP - A.PL_BOTTOM;
        this.scrollTo(Math.round(clamp((y - 9) / (track - 18), 0, 1) * this.maxTop()));
      },
    });
    scroll.classList.add("scroll");
  }

  private openStack(parent: HTMLElement, x: number, items: [string[], string, () => void][]) {
    const again = this.stack?.dataset.x === String(x);
    this.closeStack();
    if (again) return;
    const box = document.createElement("div");
    box.className = "cl-stack";
    box.dataset.x = String(x);
    box.style.cssText = `--x:${x};--n:${items.length}`;
    items.forEach(([lines, label, act], i) => {
      const b = this.hit("pl", box, 0, i * 18, 22, 18, label, { click: () => (this.closeStack(), act()) });
      const cv = document.createElement("canvas");
      cv.width = 22;
      cv.height = 18;
      const paint = (d: boolean) => A.captionButton(cv.getContext("2d")!, lines, 0, 0, 22, 18, d);
      paint(false);
      b.addEventListener("pointerenter", () => paint(true));
      b.addEventListener("pointerleave", () => paint(false));
      b.append(cv);
    });
    parent.append(box);
    this.stack = box;
  }
  private closeStack() {
    this.stack?.remove();
    this.stack = null;
  }
  private groupMenu(): MenuItems {
    const now = this.host.grouping();
    const on = now != null && now !== "none";
    return [
      { text: "No groups", checked: !on, enabled: now != null, action: () => this.host.setGrouping(null) },
      ...this.host.groupChoices().map(({ by, label }) => ({ text: `Group by ${label}`, checked: by === now, enabled: now != null, action: () => this.host.setGrouping(by) })),
      SEP,
      { text: "Fold all", enabled: on, action: () => this.host.foldAll(true) },
      { text: "Unfold all", enabled: on, action: () => this.host.foldAll(false) },
    ];
  }
  private sortMenu() {
    const by = (text: string, k: Parameters<ClassicHost["sortBy"]>[0]) => ({ text, action: () => this.host.sortBy(k) });
    this.popup([by("Sort by title", "title"), by("Sort by artist", "artist"), by("Sort by album", "album"), by("Sort by length", "duration"), by("Sort by file name", "file"), SEP, by("Original order", null)]);
  }

  startSearch() {
    const { cfg } = this.host;
    if (!cfg.pl || cfg.shade.pl) {
      cfg.pl = true;
      cfg.shade.pl = false;
      this.fit();
    }
    this.jump.hidden = false;
    this.jump.focus();
    this.jump.select();
  }
  private endSearch() {
    if (this.jump.hidden) return;
    this.jump.hidden = true;
    this.jump.value = "";
    this.jump.blur();
    this.host.search("");
    this.showCurrent();
  }

  private rowH = () => 13;
  private visible = () => Math.floor((this.host.cfg.plH - A.PL_TOP - A.PL_BOTTOM) / this.rowH());
  private maxTop = () => Math.max(0, this.host.lines().length - this.visible());
  private scrollTo(k: number) {
    const t = clamp(k, 0, this.maxTop());
    if (t === this.top) return;
    this.top = t;
    this.paintRows();
  }
  private showCurrent() {
    const t = this.host.current();
    const k = t ? this.host.lines().findIndex((r) => r.t?.path === t.path) : -1;
    if (k >= 0 && (k < this.top || k >= this.top + this.visible())) this.top = clamp(k - (this.visible() >> 1), 0, this.maxTop());
    this.paintRows();
  }
  private layoutPl() {
    const h = this.host.cfg.plH;
    this.panes.pl.full.style.setProperty("--plh", String(h));
    this.top = clamp(this.top, 0, this.maxTop());
    this.paintRows();
  }
  private paintRows() {
    this.dirty.add("pl");
    const rows = this.host.lines();
    const sel = this.host.selection();
    const n = Math.min(rows.length - this.top, this.visible());
    this.list.replaceChildren(
      ...Array.from({ length: Math.max(0, n) }, (_, j) => {
        const k = this.top + j;
        const line = rows[k];
        const d = document.createElement("div");
        const [a, b] = [document.createElement("span"), document.createElement("span")];
        d.append(a, b);
        if (line.head) {
          const h = line.head;
          d.className = `cl-row head ${h.current ? "cur" : ""}`;
          a.textContent = `${h.folded ? "+" : "-"} ${h.name} (${h.count})`;
          b.textContent = mmss(h.duration);
          return d;
        }
        const { t, i } = line;
        d.setAttribute("role", "option");
        d.setAttribute("aria-selected", String(sel.has(i)));
        d.className = ["cl-row", sel.has(i) ? "sel" : "", this.host.isPlaying(t) ? "cur" : "", this.host.isUnavailable(t) ? "gone" : "", this.dropAt === k ? "drop" : "", this.dropAt === k + 1 && j === n - 1 ? "drop-end" : ""].join(" ");
        a.textContent = `${line.n}. ${trackLabel(t)}`;
        b.textContent = t.duration ? mmss(t.duration) : "";
        return d;
      })
    );
    if (!rows.length) {
      const d = document.createElement("div");
      d.className = "cl-empty";
      d.textContent = this.jump.hidden ? "Drop music here, or press ADD" : "No songs match";
      this.list.append(d);
    }
  }

  // -------------------------------------------------------------------------
  // Updates from the player
  // -------------------------------------------------------------------------

  /** Something other than playback position changed (songs, selection, volume, toggles). */
  refresh() {
    if (!this.active) return;
    const path = this.host.current()?.path ?? null;
    if (path !== this.songPath) {
      this.songPath = path;
      this.mqOffset = 0;
      this.autoEq();
      this.showCurrent();
    }
    this.top = clamp(this.top, 0, this.maxTop());
    this.totals = null;
    this.paintRows();
    this.dirty.add("main").add("eq");
  }
  /** Only the selection changed. */
  selectionChanged() {
    if (!this.active) return;
    this.totals = null;
    this.paintRows();
  }

  frame(f: Frame, position: number, duration: number) {
    if (!this.active) return;
    const changed = f.state !== this.state;
    this.state = f.state;
    this.pos = position;
    this.dur = duration;
    this.channels = f.channels ?? null;
    this.wave = f.wave;
    let moving = false;
    for (let b = 0; b < 19; b++) {
      let v = 0;
      for (let i = Math.floor((b * 64) / 19); i < Math.floor(((b + 1) * 64) / 19); i++) v = Math.max(v, f.spectrum[i] ?? 0);
      this.bars[b] = v > this.bars[b] ? v : Math.max(v, this.bars[b] - 0.045);
      if (this.bars[b] >= this.peaks[b]) (this.peaks[b] = this.bars[b]), (this.hold[b] = 24);
      else if (this.hold[b]) this.hold[b]--;
      else this.peaks[b] = Math.max(this.bars[b], this.peaks[b] - 0.015);
      moving ||= this.peaks[b] > 0;
    }
    const sec = Math.floor(position);
    if (changed || moving || sec !== this.lastSecond || f.state === "paused") this.dirty.add("main");
    if (changed || sec !== this.lastSecond) this.dirty.add("pl");
    this.lastSecond = sec;
  }

  /** Short messages take over the song title for a moment. */
  flash(msg: string, ms = 60_000) {
    this.flashText = msg;
    this.flashUntil = performance.now() + ms;
    this.mqOffset = 0;
    this.dirty.add("main");
  }
  /** A message from the app: long ones stay until they have scrolled past. */
  notify(msg: string) {
    this.flash(msg, Math.max(3200, textWidth(msg) * 45 + 1500));
  }
  private unflash() {
    this.flashUntil = performance.now() + 500;
  }

  /** Keys that mean something different in this skin. Returns true when handled. */
  key(e: KeyboardEvent): boolean {
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === "d") this.setScale(this.host.cfg.scale === 1 ? 2 : 1);
    else if (e.ctrlKey && k === "b") return true;
    else if (e.ctrlKey && k === "t") this.host.run("time");
    else if (e.altKey && k === "g") this.togglePane("eq");
    else if (e.altKey && k === "e") this.togglePane("pl");
    else if (e.ctrlKey || e.altKey || e.metaKey) return false;
    else if (k === "e") this.togglePane("eq");
    else if (k === "j") this.startSearch();
    else return false;
    e.preventDefault();
    return true;
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private loop = (now: number) => {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this.loop);
    if (this.flashText && now > this.flashUntil) {
      this.flashText = "";
      this.mqOffset = 0;
      this.dirty.add("main");
    }
    if (now - this.mqLast > 45) {
      this.mqLast = now;
      if (this.mqScrolls() && this.pressed == null) (this.mqOffset++, this.dirty.add("main"));
    }
    const { cfg } = this.host;
    for (const w of this.dirty) {
      if (!this.height(w)) continue;
      const c = this.panes[w].ctx;
      if (w === "main") cfg.shade.main ? this.drawMainShade(c) : this.drawMain(c);
      else if (w === "eq") cfg.shade.eq ? this.drawEqShade(c) : this.drawEq(c);
      else cfg.shade.pl ? this.drawPlShade(c) : this.drawPl(c);
    }
    this.dirty.clear();
  };

  private titleText() {
    if (this.flashText) return this.flashText;
    const t = this.host.current();
    if (!t) return "Llamp";
    const n = this.host.rows().findIndex((r) => r.t === t || r.t.path === t.path);
    return `${n >= 0 ? `${n + 1}. ` : ""}${trackLabel(t)}${this.dur || t.duration ? ` (${mmss(this.dur || t.duration!)})` : ""}`;
  }
  private mqText = "";
  private mqScrolls = () => textWidth(this.mqText) > 155;

  private digits(): { d: (number | null)[]; minus: boolean; str: string } {
    const minus = this.host.toggles().remaining && this.dur > 0;
    if (this.state === "stopped") return { d: [null, null, null, null], minus: false, str: "" };
    const at = this.seekTo != null ? this.seekTo * this.dur : this.pos;
    let s = Math.max(0, Math.floor(minus ? this.dur - at : at));
    // Four digits only: from 100 minutes on, show hours and minutes.
    if (s >= 6000) s = Math.floor(s / 60);
    const [m, r] = [Math.min(99, Math.floor(s / 60)), s % 60];
    // A paused clock blinks.
    const d = this.state === "paused" && performance.now() % 1600 > 1000 && this.seekTo == null ? [null, null, null, null] : [Math.floor(m / 10), m % 10, Math.floor(r / 10), r % 10];
    return { d, minus: minus && d[3] != null, str: `${minus ? "-" : " "}${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` };
  }
  private position = () => (this.state === "stopped" || !this.dur ? null : (this.seekTo ?? clamp(this.pos / this.dur, 0, 1)));

  private drawTitleBtns(c: CanvasRenderingContext2D, w: Win) {
    const rolled = this.host.cfg.shade[w];
    if (w === "main") {
      A.titleButton(c, "menu", 6, 3, this.down("main:menu"));
      A.titleButton(c, "min", 244, 3, this.down("main:min"));
    }
    A.titleButton(c, rolled ? "unshade" : "shade", 254, 3, this.down(`${w}:shade`));
    A.titleButton(c, "close", 264, 3, this.down(`${w}:close`));
  }

  private drawMain(c: CanvasRenderingContext2D) {
    const { cfg } = this.host;
    const tg = this.host.toggles();
    const t = this.host.current();
    c.drawImage(this.body("main", A.H, A.mainBody), 0, 0);
    A.titlebar(c, "LLAMP", this.focused);
    this.drawTitleBtns(c, "main");
    A.clutterbar(c, { A: cfg.onTop, D: cfg.scale > 1 }, this.hover);
    A.playIndicator(c, this.state);
    const { d, minus } = this.digits();
    A.clock(c, d, minus);
    if (cfg.viz === "bars") A.analyzer(c, this.bars, this.peaks);
    else if (cfg.viz === "scope" && this.state === "playing") A.scope(c, this.wave);
    else if (cfg.viz === "scope") A.scope(c, [0]);
    this.drawMarquee(c);
    if (t && this.state !== "stopped") {
      // Three characters only, so 1411 shows as 14H, the way it always has.
      const kb = t.bitrate ? (t.bitrate > 999 ? `${Math.floor(t.bitrate / 100)}H` : String(t.bitrate)) : "";
      text(c, kb.padStart(3), 111, 44, A.C.lit);
      text(c, (t.sampleRate ? String(Math.floor(t.sampleRate / 1000)) : "").padStart(2), 156, 44, A.C.lit);
    }
    A.lamps(c, this.state === "stopped" ? null : this.channels);
    A.levelSlider(c, 107, 57, 68, tg.volume, tg.volume, this.down("main:vol"));
    A.levelSlider(c, 177, 57, 38, Math.abs(cfg.balance), (cfg.balance + 1) / 2, this.down("main:bal"));
    A.lampButton(c, "EQ", 219, 58, 23, 12, cfg.eq, this.down("main:eq"));
    A.lampButton(c, "PL", 242, 58, 23, 12, cfg.pl, this.down("main:pl"));
    A.seekBar(c, this.position(), this.down("main:seek"));
    A.transport(c, this.pressed?.startsWith("main:") ? this.pressed.slice(5) : null);
    A.lampButton(c, "SHUFFLE", 164, 89, 47, 15, tg.shuffle, this.down("main:shuffle"));
    A.repeatButton(c, tg.repeat, 211, 89, this.down("main:repeat"));
  }

  private drawMarquee(c: CanvasRenderingContext2D) {
    this.mqText = this.titleText();
    const bitmap = canShow(this.mqText);
    this.mqEl.hidden = bitmap;
    const scrolls = this.mqScrolls();
    if (!bitmap) {
      const span = this.mqEl.firstElementChild as HTMLElement;
      const label = scrolls ? `${this.mqText}   ***   ${this.mqText}   ***   ` : this.mqText;
      if (this.mqKey !== label) span.textContent = this.mqKey = label;
      const half = span.offsetWidth / 2 / this.host.cfg.scale;
      span.style.transform = `translateX(${scrolls && half ? -(this.mqOffset % half) * this.host.cfg.scale : 0}px)`;
      return;
    }
    c.save();
    c.beginPath();
    c.rect(110, 25, 155, 10);
    c.clip();
    if (scrolls) {
      const s = fold(`${this.mqText}  ***  `);
      const w = textWidth(s);
      const x = 111 - (this.mqOffset % w);
      text(c, s, x, 28, A.C.lit);
      text(c, s, x + w, 28, A.C.lit);
    } else text(c, this.mqText, 111, 28, A.C.lit);
    c.restore();
  }

  private drawMainShade(c: CanvasRenderingContext2D) {
    A.mainShade(c, this.focused, this.digits().str, this.position());
    if (this.host.cfg.viz !== "off") A.miniAnalyzer(c, this.bars);
    this.drawTitleBtns(c, "main");
  }

  private drawEq(c: CanvasRenderingContext2D) {
    const eq = this.host.eq();
    c.drawImage(this.body("eq", A.H, (b) => A.eqBody(b, this.host.bands)), 0, 0);
    A.titlebar(c, "LLAMP EQUALIZER", this.focused, A.SHADE_H, 6, 250);
    this.drawTitleBtns(c, "eq");
    A.lampButton(c, "ON", 14, 18, 26, 12, eq.enabled, this.down("eq:on"));
    A.lampButton(c, "AUTO", 40, 18, 33, 12, this.host.cfg.auto, this.down("eq:auto"));
    A.captionButton(c, ["PRESETS"], 217, 18, 44, 12, this.down("eq:presets"));
    A.eqGraph(c, eq.gains, eq.preamp, eq.enabled);
    for (let i = -1; i < 10; i++) A.eqSlider(c, i, i < 0 ? eq.preamp : eq.gains[i], this.down(`eq:b${i}`), eq.enabled);
  }
  private drawEqShade(c: CanvasRenderingContext2D) {
    A.eqShade(c, this.focused, this.host.toggles().volume, this.host.cfg.balance);
    this.drawTitleBtns(c, "eq");
  }

  private totals: string | null = null;
  private lengthText() {
    if (this.totals != null) return this.totals;
    const sel = this.host.selection();
    let [all, some] = [0, 0];
    for (const { t, i } of this.host.rows()) {
      all += t.duration ?? 0;
      if (sel.has(i)) some += t.duration ?? 0;
    }
    const full = `${mmss(some)}/${mmss(all)}`;
    return (this.totals = full.length <= 18 ? full : mmss(all));
  }
  private drawPl(c: CanvasRenderingContext2D) {
    const h = this.host.cfg.plH;
    c.drawImage(this.body(`pl${h}`, h, (b) => A.plBody(b, h)), 0, 0);
    A.titlebar(c, "LLAMP PLAYLIST", this.focused, A.PL_TOP - 1, 6, 250);
    this.drawTitleBtns(c, "pl");
    const max = this.maxTop();
    A.plScroll(c, h, max ? this.top / max : 0, this.down("pl:scroll"));
    for (const [k, x, lines] of A.PL_BUTTONS) A.captionButton(c, lines, x, h - 30, 22, 18, this.down(`pl:${k}`) || this.stack?.dataset.x === String(x));
    text(c, this.lengthText(), 133, h - 27, A.C.lit);
    text(c, this.digits().str, 191, h - 14, A.C.lit);
  }
  private drawPlShade(c: CanvasRenderingContext2D) {
    A.plShade(c);
    const t = this.host.current();
    const time = t?.duration ? mmss(t.duration) : "";
    const room = 228 - textWidth(time);
    let label = fold(t ? trackLabel(t) : "Llamp playlist");
    if (textWidth(label) > room) {
      while (textWidth(label) > room - 15) label = label.slice(0, -1);
      label += "...";
    }
    text(c, label, 9, 5, A.C.lit);
    text(c, time, 244 - textWidth(time), 5, A.C.lit);
    this.drawTitleBtns(c, "pl");
  }
}
