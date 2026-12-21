# xSOA

xSOA is a performance layer for the Spotify desktop app on Windows. It hooks in
before Spotify's web UI boots, cuts wasted work inside the client, and
reclaims memory once you're done looking at it.

Everything is reversible with one command (`xsoa restore`). xSOA does not
modify Spotify's native binaries or any Spicetify/Marketplace mod files, and
it is built to sit alongside Spicetify.

> Unofficial project. Not affiliated with Spotify AB or Spicetify.

## What it does

- **Runtime layer** (`src/runtime/xsoa-runtime.js`) — injected before Spotify's
  bundle and kept independent per feature:
  - global `requestAnimationFrame` pacing (`rafCap`, default 60 fps) with
    adaptive display-frame tracking, while CSS/compositor animations stay at
    the display refresh rate
  - smart pacing: while Spotify is unfocused or on battery, the cap drops
    further (`rafCapUnfocused` / `rafCapBattery`, default 30 fps, `0` = off);
    it only ever lowers `rafCap`, never raises it
  - away-state CSS animation pause (`awayAnimations`, default on): pauses
    looping CSS keyframes while Spotify is hidden or unfocused and resumes
    them when it returns
  - Spicy Lyrics tuning (built-in frame cap, developer logging off, read-time
    settings merge without touching stored settings)
  - console noise filtering by module prefix, plus per-message burst dedupe
    for repeated chatter
  - ResizeObserver coalescing, GPU adapter hint, safe CSS (no backdrop blur,
    no smooth scroll), preconnect hints. The old scroll-write no-op hook is
    off by default: reading `scrollTop` before a write forced layout.
  - away interval throttle (`awayTimers`, default on): intervals shorter than
    `awayIntervalMs` (5 s) fire at most once per window while the app is hidden
    or unfocused; long-lived auth/refresh/cleanup timers are left alone
  - image pipeline: cover-art downscaling for small thumbnails,
    `decoding="async"`, and `loading="lazy"` / low `fetchpriority` for small
    offscreen art. Work is batched one frame after the src write and known 640
    variants are rewritten before the request when a cached element size is
    available, so no layout is read inside Spotify's render path.
  - telemetry upload stub: Sentry, Spotify pixel and `melody` log uploads are
    answered locally with `202 Accepted` (license and app APIs untouched)
  - away-time GC: one `window.gc()` pass 15 s after Spotify becomes hidden or
    unfocused (enabled by `--js-flags=--expose-gc`)
  - shared long-task / long-animation-frame observers and an optional in-app
    performance HUD (fps, frame p95, jank, long tasks, JS heap, smart-pacing
    indicator)
  - optional Marketplace extension blocking filter (off by default)
- **Launch flags** - 17 Chromium flags (Crashpad reporting off, GPU
  rasterization/zero-copy, logging cleanup, Chromium domain-reliability
  beacons and ping auditing off, `--expose-gc`, and similar).
  Background/occluded renderer throttling and auto-updates are deliberately
  left alone.
- **Spotify prefs** - hardware acceleration enabled, backed up before editing
  and restored by `xsoa restore`.
- **Bundle patches** - reversible edits to Spotify's `xpui` web files. Default
  on are the runtime shim, deferred Marketplace loader, UBI highlight observer
  off, UBI impression tracking off (no poll, no per-element observer),
  event-driven focus tracking instead of the 500 ms `hasFocus()` poll, Lottie
  animations paused offscreen/hidden/unfocused, Sentry init disabled, a 1 s
  floating-ui scrollable cache, telemetry preconnect hints stripped from
  `index.html`, and route-chunk prefetching deferred until after load/idle.
  Also default-on: OverlayScrollbars updates are coalesced to a frame (or a
  0 ms task while hidden), React Query mutation notifications are batched to
  1 s while away and flushed on focus, and React Aria top-layer mutations are
  coalesced into one DOM walk per frame. Riskier Popper-scale and no-animation
  patches stay experimental/off.
- **Memory trimmer** — a small Rust helper (`bin/xsoa-trimmer.exe`, built from
  `src/trimmer/main.rs` with `rustc`, no crates) that calls `EmptyWorkingSet`
  on Spotify processes after the app has been minimized, hidden, or unfocused
  for a short delay (20 s), and only above per-role working-set budgets.
  `xsoa trimmer on --no-unfocused` restores minimized/tray-only trimming. It is
  compiled as a Windows GUI-subsystem binary, so the per-user HKCU Run entry
  launches it directly with no console window, VBS script, or `wscript.exe`.
- **Diagnostics** — install detection, bundle/mod scanning, Chrome debug log
  inspection, live runtime stats, a long-running monitor, and CDP-based
  benchmarking/profiling tools.

## Requirements

- Windows 10/11 (x64)
- Node.js 22 or newer
- Spotify desktop for Windows (CEF/Chromium-based)
- Spicetify + Marketplace mods are optional and supported
- `rustc` on `PATH` to rebuild the trimmer binary when needed

## Quick start

```powershell
node src/cli.mjs apply      # apply everything (runtime, flags, prefs, GPU, logs)
node src/cli.mjs status     # show what is currently applied
node src/cli.mjs restore    # undo everything xSOA changed
```

## Common commands

| Command | Purpose |
| --- | --- |
| `xsoa detect` | Spotify/Spicetify paths, versions, mods |
| `xsoa doctor` | Scan bundle and mods for expensive patterns |
| `xsoa logs [--top N]` / `logs --truncate` | Inspect or trim `chrome_debug.log` |
| `xsoa gpu [on\|off]` | Windows high-performance GPU preference for `Spotify.exe` |
| `xsoa prefs <key> <value>` | Edit a Spotify preference (close Spotify first) |
| `xsoa shortcut` | Desktop shortcut with xSOA flags |
| `xsoa trim` / `trimmer on\|off` / `trimmer status` | Working-set trimmer controls, live options and freed-MB stats |
| `xsoa launch [--isolated] [--port N]` / `stop` | Launch/stop Spotify with CDP attached |
| `xsoa mods` / `mods block <id>` / `mods filter on\|off` | Marketplace extension visibility/filter |
| `xsoa spicy [on\|off]` / `spicy fps <n>` | Spicy Lyrics tuning status and controls |
| `xsoa runtime` | Live runtime stats from the running Spotify (incl. rAF state + p95) |
| `xsoa runtime raf <0\|15-240>` | Cap page JS animation frames (default 60, `0` = off) |
| `xsoa runtime set <key> <value>` | Toggle a runtime feature (e.g. `rafCapBattery 0`, `preconnect off`) |
| `xsoa loaf [--json] [--from N]` | Long-frame attribution |
| `xsoa hud [on\|off]` | Toggle the in-app performance pill |
| `xsoa monitor` / `monitor-stop` | Long-running live profiler |
| `xsoa bench` / `profile` | Scripted timing runs (use after a change) |
| `xsoa optimize [--all] [--experimental]` | Apply only the bundle patches |

Run `node src/cli.mjs help` for the full command list.

## Runtime tuning

Runtime settings persist in `localStorage['xsoa:config']` and are editable from
the CLI or live via `window.__xsoa.set(name, value)`:

- `node src/cli.mjs runtime raf 0` restores full display-rate JS animations.
- `node src/cli.mjs runtime raf 90` changes the cap.
- `node src/cli.mjs runtime set rafCapUnfocused 0` disables the unfocused cap.
- `node src/cli.mjs runtime set rafCapBattery 0` disables the battery cap.
- `node src/cli.mjs runtime set preconnect off` or `set imgDownscale off`
  toggles a single feature; `set blockTelemetry off`, `set gcHidden off`,
  `set awayAnimations off`, or `set awayTimers off` disables the upload stub,
  away-time GC, away CSS animation pause, or away-time interval throttle.
- `node src/cli.mjs trimmer on --no-unfocused` keeps trimming limited to
  minimized/tray states; plain `trimmer on` includes unfocused/occluded.
- `node src/cli.mjs mods filter on` enables the optional extension filter.
- `node src/cli.mjs spicy off` disables Spicy tuning; reload to apply.

Smart pacing only reacts to `focus`/`blur`/`visibilitychange` and, when
available, the Battery Status API. It never raises the cap above `rafCap` and
existing `rafCap: 0` still disables all pacing. Config saved by older runtimes
is migrated in place without dropping existing choices; the one-time
`extensionFilter` reset for pre-v2 configs is unchanged.

See [CHANGELOG.md](CHANGELOG.md) for what changed between runtime versions and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.

## Undo and local state

- `node src/cli.mjs restore` removes the injected runtime file and script tag,
  restores flags/preferences/GPU/shortcut changes, and stops the trimmer.
- Backups and state live in `.xsoa-backup/` (git-ignored).
- Generated artifacts (`bin/`, `benchmarks/`) are git-ignored.

## Swift CLI (preview)

`swift/` contains a Swift rewrite of the CLI/orchestration layer. It keeps the
JavaScript runtime unchanged (it must run inside Spotify's renderer) and keeps
the Windows Rust trimmer as-is. The Swift build embeds the runtime file, ports
all patch transforms with backup/restore state, reads Spicetify's INI, applies
the same launch flags, and supports Linux system installs (deb/rpm and Arch
`.pkg.tar.zst` layouts) in addition to Windows.

Build and run it with:

```sh
cd swift
swift build -c release
.build/release/xsoa status
```

Commands currently implemented: `version`, `detect`, `status`, `doctor`,
`apply`, `optimize <ids>`, `restore`, `prefs`, `gpu`, `trimmer`, and
`update [check|install|auto]`. Until Swift/Node parity is released,
the Node CLI remains authoritative for daily use.

`update` reads the release manifest published by GitHub Actions and verifies
SHA-256 checksums before staging a silent self-update; the updater then
re-applies patches when Spotify's version changed. The injected runtime and
mod files are never replaced by the updater.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
