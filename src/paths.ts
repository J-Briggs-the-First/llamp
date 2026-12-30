// File paths as the system gives them: "/home/me/a.mp3", "C:\\Music\\a.mp3" or "\\\\nas\\music\\a.mp3".

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** The path with "/" between folders. A "\" in a Linux file name is left alone. */
export const slashed = (p: string) => (WINDOWS_PATH.test(p) ? p.replace(/\\/g, "/") : p);

export const baseName = (p: string) => slashed(p).split("/").pop() ?? p;
