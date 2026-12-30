/// <reference types="vite/client" />
// Differences between desktop systems that the UI has to know about.

export const isWindows = navigator.userAgent.includes("Windows");

/**
 * WebView2 can't combine files dropped from Explorer (which Tauri handles) with HTML5
 * drag and drop: the latter simply never starts. This replays mouse drags on
 * `draggable="true"` elements as the usual dragstart / dragover / drop / dragend events,
 * so the same handlers work on every system.
 */
function emulateDragAndDrop() {
  const THRESHOLD = 5;
  const EDGE = 28;
  let src: HTMLElement | null = null;
  let home: HTMLElement | null = null;
  let start = { x: 0, y: 0 };
  let last: PointerEvent | null = null;
  let data: DataTransfer | null = null; // set while a drag is running
  let accepted = false;
  let scrolling = 0;

  const fire = (type: string, target: Element, at: PointerEvent) =>
    // dispatchEvent is false when a handler called preventDefault, which is how a target accepts a drop.
    !target.dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: at.clientX, clientY: at.clientY, ctrlKey: at.ctrlKey, shiftKey: at.shiftKey, dataTransfer: data })
    );
  const under = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY);

  // Long lists scroll when the pointer rests near their top or bottom edge.
  const autoScroll = () => {
    if (!data || !last) return;
    let box = under(last)?.closest<HTMLElement>("*") ?? null;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (box) {
      const r = box.getBoundingClientRect();
      if (last.clientY < r.top + EDGE) box.scrollTop -= 8;
      else if (last.clientY > r.bottom - EDGE) box.scrollTop += 8;
    }
    scrolling = requestAnimationFrame(autoScroll);
  };

  const finish = (e: PointerEvent, drop: boolean) => {
    if (data) {
      const target = under(e);
      if (drop && accepted && target) fire("drop", target, e);
      // The list may have been redrawn since the drag began.
      const end = src?.isConnected ? src : home;
      if (end) fire("dragend", end, e);
      document.documentElement.style.cursor = "";
      cancelAnimationFrame(scrolling);
      // The click that follows the release belongs to the drag.
      const swallow = (c: Event) => (c.preventDefault(), c.stopImmediatePropagation());
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    }
    src = home = last = data = null;
    accepted = false;
  };

  window.addEventListener("dragstart", (e) => e.isTrusted && (e.preventDefault(), e.stopImmediatePropagation()), true);
  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    src = (e.target as Element).closest<HTMLElement>('[draggable="true"]');
    home = src?.parentElement ?? null;
    start = { x: e.clientX, y: e.clientY };
  }, true);
  window.addEventListener("pointermove", (e) => {
    if (!src) return;
    last = e;
    if (!data) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < THRESHOLD) return;
      data = new DataTransfer();
      if (fire("dragstart", src.isConnected ? src : home!, e)) return void (src = data = null); // a handler refused it
      document.documentElement.style.cursor = "grabbing";
      scrolling = requestAnimationFrame(autoScroll);
    }
    const target = under(e);
    accepted = !!target && fire("dragover", target, e);
  }, true);
  window.addEventListener("pointerup", (e) => finish(e, true), true);
  window.addEventListener("pointercancel", (e) => finish(e, false), true);
  window.addEventListener("keydown", (e) => {
    if (!data || e.key !== "Escape" || !last) return;
    e.stopImmediatePropagation();
    finish(last, false);
  }, true);
}

/** Keeps the browser inside the window from acting like one (reload, print, find, back, its own menu). */
function muteBrowserKeys() {
  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    const ctrl = e.ctrlKey && !e.altKey;
    if (["f3", "f5", "f7", "browserback", "browserforward", "browserrefresh"].includes(k)
      || (ctrl && ["r", "p", "f", "g", "j", "u", "s", "h"].includes(k))
      || (e.altKey && (k === "arrowleft" || k === "arrowright"))) e.preventDefault();
  }, true);
  window.addEventListener("contextmenu", (e) => {
    if (!(e.target as Element).closest("input, textarea, [contenteditable=true], .copyable")) e.preventDefault();
  });
}

export function setupPlatform() {
  if (!isWindows) return;
  emulateDragAndDrop();
  // Reload and dev tools stay available under `pnpm tauri dev`.
  if (!import.meta.env.DEV) muteBrowserKeys();
}
