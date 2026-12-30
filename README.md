# Llamp

A modern, clean-room music player inspired by the classic desktop players of the late 90s.
Rust audio core, TypeScript UI, built on [Tauri 2](https://tauri.app). Ubuntu and Windows;
macOS, Android and iOS later from the same codebase.

> Llamp is an original project. It contains no code, artwork or trademarks from Winamp or
> Llama Group. The circular gold lightning-bolt logo in `branding/` is original artwork.

## What works (Phase 1 MVP)

- Plays local MP3, FLAC, OGG/Vorbis, WAV, M4A/AAC, AIFF and more (Symphonia decoder, pure Rust)
- 10-band equalizer (31 Hz to 16 kHz) with preamp, 20+ presets, quick shapes and saved presets
- Playlists: add files or folders, drag files in from the file manager, reorder by dragging,
  rename (double-click the title), delete, search, multi-select (Ctrl/Shift), Delete to remove
- Shuffle, repeat all / one, elapsed or remaining time (click the clock), Up next and History
- GPU visualizer (WebGL2): Spectrum, Halo and Scope modes, plus a mini meter in the now-playing card
- Cover art from tags or `cover.jpg` / `folder.jpg`; songs without art show a pixel-art llama with headphones (navy or neon, or a generated cover: Settings › Appearance)
- Songs, Albums and Artists views (artists use their album art), History and Up next
- Your own cover for each playlist (click the cover on its page, or right-click it in the sidebar)
- Group a playlist or all songs by artist, album or first letter; fold groups by clicking their headings
- Large collections: Add folder scans and reads tags on all CPU cores with a progress window
  (percentage, songs added, time left, Cancel). Lists draw only the rows on screen, so 150,000 songs scroll smoothly
- No duplicates: a song already in the library (same file, or same artist, title, album and length) is not added
  again, and the better-quality copy wins. Remove duplicates (Songs view, a playlist, or Settings › Library) cleans up the rest
- Imported playlists keep songs that aren't on this computer, greyed out. Right-click to locate the file, or use
  Find missing; they are also matched automatically whenever new music is added
- Moved your music? Missing songs are detected at startup and greyed out. Add the folder where they are now
  (or use Find missing) and Llamp works out the new location from the folder structure, then by artist and title
- Sidebar sections fold away by clicking their titles; columns can be dragged into any order (both remembered)
- Sortable columns (click a title: ascending, descending, off) and a column picker (⋮) with Track, Bitrate,
  Sample rate, Format and File
- Settings (gear, top left or Ctrl+,): accent colour, layout, seek step, resume, history, reset
- Two skins (Settings › Appearance): **Modern**, and **Throwback**, a compact late-90s player with main window, equalizer
  and playlist stacked together. Throwback has pixel artwork at the classic sizes (original, double or triple), roll-up
  strips, a scrolling title, analyzer and oscilloscope, balance, a per-song AUTO equalizer, and native menus (right-click).
  Click the gold bolt for Settings
- Playlist files: import M3U, M3U8, PLS and XSPF (button, drag and drop or `llamp list.m3u8`); export as M3U8
- Spotify playlist import (Settings › Spotify): sign in with your own Spotify app's Client ID (PKCE, no secret). Imported playlists appear under Your Spotify playlists; tracks are matched to local files
- Missing songs play through the Spotify app (Spotify Premium, app installed on this computer): Llamp starts, pauses, seeks and
  skips them over the Web API, so a mixed playlist runs straight through. Songs missing from local playlists are looked up by
  artist, title and length. Spotify plays its own sound, so the equalizer and visualizer don't apply. Turn it off in Settings › Spotify
- Custom title bar with settings; collapse buttons inside each sidebar (Ctrl+B left, Ctrl+Shift+B right); play / pause always in the centre
- MPRIS: media keys, desktop media widgets and controllers such as Empress. On Windows, media keys and the volume flyout
- Open with: `llamp song.mp3 ~/Music/Album` adds and plays them
- Everything is remembered between launches. The library, playlists and history are kept in
  `~/.local/share/app.llamp.player/library.json` (Windows: `%APPDATA%\app.llamp.player\library.json`); settings stay in the web view's storage

### Keyboard

| Key | Action | Key | Action |
|---|---|---|---|
| Z | Previous | X | Play / restart |
| C or Space | Pause / resume | V | Stop |
| B | Next | S / R | Shuffle / repeat |
| ← / → | Seek 5 s | ↑ / ↓ | Volume |
| J | Search | L or Ctrl+O | Add files |
| E | Show / hide equalizer | Double-click | Play track |
| Ctrl+, | Settings | | |
| Enter | Play selected | Delete | Remove selected |

## Build on Ubuntu

```bash
sudo apt install libwebkit2gtk-4.1-dev libasound2-dev libssl-dev librsvg2-dev \
  libayatana-appindicator3-dev build-essential pkg-config curl
curl https://sh.rustup.rs -sSf | sh       # Rust
# Node 20+ and pnpm (npm i -g pnpm)
pnpm install
pnpm tauri dev                            # run with hot reload
pnpm tauri build --bundles deb,appimage   # installers in src-tauri/target/release/bundle/
cd src-tauri && cargo test                # engine tests

# Mixed playlists against a simulated Spotify (straight, controls or problems)
pnpm tauri build --debug --no-bundle
xvfb-run -a dbus-run-session -- node tests/spotify/mixed.mjs straight
```

## Build on Windows

Install Rust (with the Visual Studio C++ build tools), Node 22 and pnpm, then:

```powershell
pnpm install
pnpm tauri build --bundles nsis   # src-tauri\target\release\bundle\nsis\Llamp_<version>_x64-setup.exe
```

`.github/workflows/windows.yml` does the same for every pull request and for `main`: it builds the
installer (artifact `llamp-windows-installer`), installs it, uses the app and uninstalls it.
The installer needs no administrator rights. It isn't code-signed yet, so Windows SmartScreen warns the first time.

## Layout

```
src-tauri/src/audio/engine.rs    decoder thread, output callback, play/pause/seek/end-of-track
src-tauri/src/audio/eq.rs        10-band biquad equalizer + preamp
src-tauri/src/audio/analyzer.rs  FFT spectrum (64 log bands) and waveform for visualizers
src-tauri/src/audio/resample.rs  streaming resampler to the sound card's rate
src-tauri/src/spotify.rs         Spotify sign-in, playlist import, Web API calls
src-tauri/src/spotify_player.rs  plays missing songs in the Spotify app and keeps in step with it
src-tauri/src/library.rs         folder scanning, tags, cover art
src-tauri/src/lib.rs             Tauri commands and the 60 fps frame event
src/main.ts                      UI state, playlists, queue, EQ panel, shortcuts
src/visualizer.ts                WebGL2 shader visualizer
src/styles.css                   default dark skin
src/classic/skin.ts              Throwback skin: layout, input, window size
src/classic/art.ts, font.ts      Throwback artwork and bitmap font, drawn in code (original, no bitmaps)
```

## Roadmap

1. **MVP** (done): local playback, playlists, EQ, dark skin, modern visualizer.
2. **Classic mode**: Throwback skin and skin picker (done), `.wsz` skin loading,
   Milkdrop-style presets (butterchurn), media library with artists and albums, MPRIS media keys,
   global hotkeys, gapless and crossfade, ReplayGain, internet radio.
3. **Spotify plugin** (Premium account, Spotify developer terms), last.fm scrobbling.
4. **Windows** (in progress: installer builds), macOS, then Android and iOS.
