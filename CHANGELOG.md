# Changelog

All notable changes to xSOA. The xSOA runtime carries its own semantic version
(visible via `xsoa runtime` and `window.__xsoa.version`); the npm package stays
at `0.1.0` while the CLI surface is still settling.

## 2026-12-21 — runtime 1.4.0

### Runtime

- **Smart pacing**: new `rafCapUnfocused` and `rafCapBattery` settings (both
  `30`, `0` disables). Focus/blur/visibility events and the Battery Status API
  can now lower the effective cap below `rafCap`; they never raise it, and
  `rafCap: 0` still turns all pacing off.
- **Sentry-proof rAF installation**: the wrapped rAF/cancel pair is recorded in
  `window.__xsoaRaf` / `window.__xsoaCancelRaf` with `window.__xsoaRafInstalled`
  as a stable guard, so Sentry's post-boot wrapper can no longer make the
  runtime double-install or bypass pacing.
- **Slimmer rAF hot path**: callback queue maps are reused, the per-frame
  flusher is hoisted, and frame cost is tracked in a fixed ring buffer for a
  cheap p95 readout.
- **Broader image pipeline**: Spotify CDN hosts are recognized explicitly
  (`i.scdn.co`, `mosaic.scdn.co`, `image-cdn-*.spotifycdn.com`), small images
  get `decoding="async"`, `loading="lazy"` and low `fetchpriority`, and elements
  reused for new art can be downscaled again.
- **Quieter console**: noise filter now covers Spicy Lyrics, Marketplace and
  Spicetify prefixes, plus a per-message burst limiter (`consoleThrottled`) so
  repeated identical logs cannot flood the renderer console.
- **HUD upgrades**: frame p95, long-task count, JS heap, and a smart-pacing
  state indicator (`battery` / `unfocused` + active cap).
- **Structured live report**: `xsoa runtime` now includes `rafInfo` (base,
  effective, unfocused and battery caps, focus/hidden/battery flags, p95) and
  the new image/console counters.

### Trimmer

- Rust helper now builds as a Windows GUI-subsystem binary
  (`#![windows_subsystem = "windows"]`), so Windows launches `xsoa-trimmer.exe`
  directly with no console window.
- HKCU Run autostart points at the exe with `--daemon --delay=... --state=...`
  instead of `wscript.exe` + generated VBS. Existing VBS registrations are
  migrated on `trimmer on` / removed on `off` and `restore`.
- Trimmer state now records `lastPassAtMs`; `xsoa trimmer status` shows when
  the last pass ran alongside passes, trims, freed MB and per-process working
  sets.
- Rebuilt binaries restart a running daemon so new code takes effect on
  `trimmer on` / `apply`.

### Repo

- Added `.gitattributes` (LF normalization), this changelog, and
  `docs/ARCHITECTURE.md`.
- README updated for smart pacing, the image pipeline, HUD fields, trimmer
  autostart changes, and runtime tuning commands.
- No tests were added in this pass (explicitly skipped); runtime logic was
  still exercised with a local throwaway harness outside the repo.

## Earlier — initial toolkit (runtime 1.3.0)

- Runtime shim injected before Spotify's bundle: global rAF cap (60 default),
  Spicy Lyrics read-time settings merge, console noise filter, ResizeObserver
  coalescing, scroll write no-ops, GPU adapter hint, safe CSS, preconnect hints,
  cover-art downscaling, shared long-task/LoAF observers, shadow-DOM HUD, and
  an opt-in Marketplace extension filter (off by default).
- Safe Chromium launch flags, Spotify preference and Windows GPU-preference
  helpers, log inspection/truncation, desktop shortcuts with xSOA flags.
- Rust working-set trimmer (`EmptyWorkingSet` only after Spotify is minimized
  or hidden past a delay, with per-role budgets) and CLI wrapper.
- Unified `xsoa` CLI with `detect`, `doctor`, `apply`, `status`, `restore`,
  `launch`, `mods`, `spicy`, `runtime`, `loaf`, `hud`, `monitor`, plus
  CDP-based benchmark/profile helpers.
- AGPL-3.0-only license, README, `.gitignore` for generated artifacts.
