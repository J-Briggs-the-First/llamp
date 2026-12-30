// A stand-in for Spotify: the Web API calls Llamp makes, and an "app" with its own clock.
import http from "node:http";

export const CATALOG = {
  "spotify:track:S1": { name: "Harbour Lights", artist: "Aurora Vale", ms: 8000 },
  "spotify:track:M1": { name: "Paper Boats", artist: "Delta Moth", ms: 7000 },
  "spotify:track:S2": { name: "Slow Orbit", artist: "Juniper Fall", ms: 9000 },
  "spotify:track:AUTO": { name: "Something Spotify Picked", artist: "Autoplay", ms: 60000 },
};

export function startMock(port) {
  const t0 = Date.now();
  const s = { open: false, uri: null, playing: false, base: 0, at: 0, volume: 100, log: [], block: null };
  const log = (e, extra = {}) => s.log.push({ t: Date.now() - t0, e, ...extra });
  const dur = () => CATALOG[s.uri]?.ms ?? 0;
  const pos = () => (s.playing ? s.base + Date.now() - s.at : s.base);
  const set = (uri, playing, base) => {
    if (s.playing && (!playing || uri !== s.uri)) log("silent", { uri: s.uri, at: Math.round(pos()) });
    if (playing && (!s.playing || uri !== s.uri)) log("sound", { uri });
    Object.assign(s, { uri, playing, base, at: Date.now() });
  };
  // Like the real app with Autoplay on: when a song ends, something else starts.
  const clock = setInterval(() => s.playing && pos() >= dur() && set("spotify:track:AUTO", true, 0), 20);
  const item = (uri) => {
    const c = CATALOG[uri];
    return { uri, type: "track", name: c.name, artists: [{ name: c.artist }], album: { name: "Demo", images: [] }, duration_ms: c.ms };
  };
  const device = () => ({ id: "dev1", name: "Desk", type: "Computer", is_active: !!s.uri, is_restricted: false, supports_volume: true, volume_percent: s.volume });
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const key = `${req.method} ${u.pathname}`;
      const send = (code, body) => (res.writeHead(code, { "Content-Type": "application/json" }), res.end(body ? JSON.stringify(body) : undefined));
      const err = (code, message, reason) => send(code, { error: { status: code, message, reason } });
      if (key !== "GET /me/player") log(key, { q: u.search });
      if (s.block?.(key)) return err(...s.block(key));
      if (key === "GET /me/player/devices") return send(200, { devices: s.open ? [device()] : [] });
      if (key === "GET /search") {
        const q = u.searchParams.get("q").toLowerCase();
        const hits = Object.keys(CATALOG).filter((k) => q.includes(CATALOG[k].name.toLowerCase()));
        return send(200, { tracks: { items: hits.map(item) } });
      }
      if (!s.open) return key === "GET /me/player" ? send(204) : err(404, "Player command failed: No active device found", "NO_ACTIVE_DEVICE");
      switch (key) {
        case "GET /me/player":
          return s.uri ? send(200, { is_playing: s.playing, progress_ms: Math.round(pos()), item: item(s.uri), device: device() }) : send(204);
        case "PUT /me/player/play": {
          const b = raw ? JSON.parse(raw) : {};
          if (b.uris) set(null, false, 0), set(b.uris[0], true, b.position_ms ?? 0);
          else if (s.playing) return err(403, "Player command failed: Restriction violated", "UNKNOWN");
          else set(s.uri, true, s.base);
          return send(204);
        }
        case "PUT /me/player/pause":
          if (!s.playing) return err(403, "Player command failed: Restriction violated", "UNKNOWN");
          set(s.uri, false, pos());
          return send(204);
        case "PUT /me/player/seek":
          Object.assign(s, { base: +u.searchParams.get("position_ms"), at: Date.now() });
          return send(204);
        case "PUT /me/player/volume":
          s.volume = +u.searchParams.get("volume_percent");
          return send(204);
      }
      err(404, "Not mocked");
    });
  });
  server.listen(port, "127.0.0.1");
  return { s, set, pos, log, stop: () => (clearInterval(clock), server.close()) };
}
