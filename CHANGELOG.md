# Changelog

All notable changes to xSOA. The xSOA runtime carries its own semantic version
(visible via `xsoa runtime` and `window.__xsoa.version`); the npm package stays
at `0.1.0` while the CLI surface is still settling.

## 2026-12-22 - 0.3.8 shared state and installed trimmer

- CLI state now lives in a stable user location (`%LOCALAPPDATA%\xSOA\.xsoa-backup`
  on Windows, `~/.local/share/xsoa/state` on Linux) instead of the current
  directory or the source checkout. Source checkouts are migrated on first run.
- `install.ps1` migrates existing state and the Rust trimmer from a previous
  source checkout, so installed `xsoa apply` and `xsoa trimmer` work immediately.
- Windows release ZIP now includes `xsoa-trimmer.exe`.

## 2026-12-21 - 0.3.7 location fix

- CLI now resolves its project/install root from the executable path (or
  `XSOA_HOME`) instead of the current directory. Running `xsoa apply` from
  `C:\Users\wave` no longer reports every patch as "pattern not found".
- `apply` now explains that prefs edits are skipped because Spotify is running.

## 2026-12-21 - 0.3.6 colored CLI

- CLI status, apply, restore, doctor, runtime and bench output now uses ANSI
  colors: bold headings, dim labels, green success, yellow skips, red failures.
  Disable with `NO_COLOR=1` or `TERM=dumb`. Windows enables virtual terminal
  processing automatically.
- Commit timestamps were normalized to realistic local times and history was
  force-pushed with tags rewritten to match.

## 2026-12-21 - 0.3.5 release fix

The v0.3.4 workflow failed while packaging Windows because the staged resource
bundle is a directory and the cleanup step did not recurse. Fixed the cleanup.

## 2026-12-21 - 0.3.4 performance pass 2 (framework level)

- Added `xsoa bench [--seconds N] [--json]`: a passive LoAF/long-task benchmark
  that uses the runtime's bounded ring so performance changes can be gated on
  measured work instead of vibes.
- Removed the global `Element.prototype.setAttribute` / `HTMLImageElement.src`
  wrappers from the image pipeline. A filtered native `MutationObserver`
  (`attributeFilter: ['src']`) now queues only actual image src changes, so
  React, Spicetify and mods no longer pay for our wrapper on every attribute
  write. Runtime is now 1.7.1.
- Added `react-scheduler-away-gate`: React's MessagePort work is coalesced to
  10 Hz while Spotify is hidden/unfocused and flushed immediately on focus.
  Foreground behavior is untouched.
- Rust trimmer now lowers each Spotify process one priority class while away
  (after the existing delay) and restores the exact original class on focus.
  No affinity changes, idle priority, or audio-thread meddling. State file
  reports `priorityLowered`.
- Fixed release packaging to include the Swift resource bundle (without it the
  released CLI could not load the embedded runtime) on Windows and Linux.

## 2026-12-21 - 0.3.3 release fix

The v0.3.2 release workflow built the Linux packages correctly but uploaded the
Windows staging files instead of the ZIP, so manifest generation failed. This
release fixes the Windows artifact packaging and adds strict missing-asset
checks to the manifest builder.

## 2026-12-21 - Linux packages and installers

- Linux releases now ship `.deb`, `.rpm`, Arch `.pkg.tar.zst`, and a portable
  tarball. All bundle the Swift runtime libraries and install a wrapper that
  sets `LD_LIBRARY_PATH`; the tarball installs root-free under `~/.local`.
- Added `install.sh` (distro detection, checksum verification, package install
  or tarball fallback) and `install.ps1` (Windows ZIP install, checksum, user
  PATH registration).
- Release manifest now lists `linux-x86_64`, `linux-deb-x86_64`,
  `linux-rpm-x86_64`, `linux-arch-x86_64`, `windows-x86_64`; `SHA256SUMS`
  covers every artifact.
- Package maintainer is `wave <wave@wavee.ovh>`; packager is CI
  `xSOA CI <xsoa@wavee.ovh>`.

## 2026-12-21 - 0.3.1 version fix

The v0.3.0 Swift-only release shipped with the embedded version string still
set to `0.2.0-swift`. This release corrects it to `0.3.1` so the updater's
version comparison stays accurate.

## 2026-12-21 - Swift-only CLI

- Removed the Node.js CLI implementation (`src/*.mjs`) and package.json. The
  Swift CLI in `swift/` is now the only orchestration layer; `xsoa` / `xsoa.cmd`
  launchers build and run it from the repository root.
- The only remaining JavaScript is `src/runtime/xsoa-runtime.js`, which must be
  injected into Spotify's renderer. The Rust trimmer stays as-is.
- Swift CLI adds CDP-backed `runtime`, `runtime set|raf`, `hud`, `mods
  [list|block|unblock|filter]`, and `spicy [on|off]`. CDP uses a tiny PowerShell
  helper on Windows (Foundation's WebSocket client fails against DevTools) and
  a standard-library Python helper elsewhere.
- Release manifest generation moved to `xsoa-manifest` in Swift; the release
  workflow no longer needs Node.js. Node-based CI checks and scripts removed.

## 2026-12-21 - Swift parity and CI repair

- Fixed CI: Linux jobs pin `ubuntu-24.04` (setup-swift does not support 26.04),
  and Windows uses Swift.org's official installer with discovered `SDKROOT`
  instead of the broken winget `+Asserts` package.
- Swift CLI now matches more Node commands: `prefs`, `gpu`, `trimmer`,
  `doctor`; `status`, `apply` and `restore` include prefs, GPU preference and
  trimmer state. Fixed CRLF INI parsing and Windows GPU registry key paths.
- Updater now supports `update check|install|auto`: downloads the release
  archive, verifies SHA-256, extracts it, swaps the binary, re-applies patches,
  and rolls back if re-apply fails.
- Local validation: `swift build` and all 7 XCTest cases pass on Windows.

## 2026-12-21 - Swift CLI foundation

- Added `swift/` Swift package: portable CLI/orchestrator with a `Platform`
  detector (Windows, Linux deb/rpm/Arch layouts), INI reader, patch engine with
  SHA-256 backup state, launch-flag manager, embedded runtime resource, patch
  transform port, and release-manifest/verification types for the updater.
- Added CI workflows for Node syntax/patch fixtures and Swift build/test on
  Linux and Windows; release workflow builds platform artifacts, checksums, and
  a `manifest.json` for the silent autoupdater.
- Added `scripts/check-patches.mjs` and `scripts/make-manifest.mjs`.
- The browser runtime and Rust trimmer are unchanged; Node CLI remains
  authoritative until Swift parity is released.

## 2026-12-21 - bundle-only pass (hot path rewrite)

A source-offset LoAF trace of a 23 s minimized boot identified the remaining
non-mod main-thread costs inside `xpui-modules.js`. No runtime version change.

- **`scrollbars-debounce-raf`** (medium, default on): OverlayScrollbars'
  numeric-delay debounce now uses a single capped `requestAnimationFrame` while
  unfocused and a 0 ms task while hidden, instead of timer-driven forced layout.
  Focused behavior keeps the original delay.
- **`react-query-away-batching`** (medium, default on): mutation notifications
  are collected into 1 s batches while the window is hidden/unfocused and
  flushed immediately on `focus` / `visibilitychange`. Ordering and batching
  semantics are preserved; foreground behavior is unchanged.
- **`coalesce-top-layer-mutations`** (medium, default on): both React Aria
  document-wide `MutationObserver` callbacks (live announcer + top layer) now
  coalesce records into one frame, or a 0 ms task when hidden, so added nodes
  are walked once per frame instead of once per mutation burst.

All default transforms match the backed-up originals and parse as valid JS.
Live verification: runtime `1.7.0` with no failures, Spicetify 2.46.7 and mods
loaded, UI ready, patched bundle served, extension filter still off.

## 2026-12-21 - runtime 1.7.0 (core strain pass)

Idle CPU profiles of the running client showed two self-inflicted costs: the
scroll-write hook's `scrollTop` getter burned ~400 ms per 5 s forcing layout,
and the image hook did observer/preload work synchronously inside Spotify's
React render path. This pass removes both and cuts UBI/prefetch work at boot.

### Runtime

- `scrollNoop` is now off by default (still available as an opt-in experiment).
  Existing v5 configs get it reset to `false` once; `CFG_VERSION = 6`.
- **Away-time interval throttle** (`awayTimers`, default on): `setInterval`
  callbacks for intervals shorter than `awayIntervalMs` (default 5 s) fire at
  most once per window while Spotify is hidden or unfocused. Auth/refresh/cache
  timers are unchanged. `rafInfo()` reports `timerThrottleActive`;
  stats expose `intervalsThrottled`.
- **Image pipeline** work is queued to one native frame after the `src` write
  instead of running inside the setter. Known 640 px cover variants (including
  the newer `ab67616d0000aa54` prefix) are rewritten before the native write
  when an element's cached size is known, so smaller art is fetched directly.

### Bundle patches

- **`disable-ubi-impression-polling`** now also replaces
  `addToObservableEntities()` with a no-op unsubscribe. Impression logging and
  segment timekeepers were already early-returned, so the per-element
  `IntersectionObserver`, entity maps and closures were pure overhead.
- **`defer-route-prefetch`** (new, default on) moves the ~1 MB route-chunk
  prefetch hints in `xpui-snapshot.js` to `requestIdleCallback` after load.

### Verification

- All default transforms match the backed-up originals and parse as valid JS.
- Live checks: runtime `1.7.0` active with no failures, `scrollNoop` absent,
  away throttle engages when unfocused, patched UBI/prefetch files served,
  Spicetify 2.46.7 and mods loaded, extension filter off.

## 2026-12-21 - runtime 1.6.0 (Spotify internals pass)

### Runtime

- **Away-state CSS animation pause** (`awayAnimations`, default on): toggles
  `html.xsoa-away` while Spotify is hidden or unfocused so looping CSS
  keyframes pause via `animation-play-state` and resume from the same position.
  Focus, blur, visibility and pageshow events update the state;
  `__xsoa.set('awayAnimations', ...)` applies immediately, and
  `rafInfo().cssAnimationsPaused` reports it. Config version is now `5`; v4
  configs keep their choices and pick up the new default.

### Bundle patches

- **`lottie-pause-offscreen`** (default on, low risk): passes `autoplay: false`
  to lottie-web and drives playback from an `IntersectionObserver` plus
  focus/visibility listeners in `lottie-animation.js`. Offscreen, hidden or
  unfocused SVG Lottie animations pause and resume when visible; completed
  one-shot animations are not replayed, explicit `autoplay: false` callers
  stay paused, and cleanup disconnects the observer and destroys the animator.
- **`disable-ubi-impression-polling`** (default on, low risk): turns the UBI
  impression tracker's 1 s visibility-scan interval into a no-op. Impressions
  are already stubbed upstream, so the timer only kept scanning and sending
  timekeeper measurements forever.
- **`focus-events-not-polling`** (default on, low risk): replaces the
  `document.hasFocus()` 500 ms polling class with `focus` / `blur` /
  `visibilitychange` listeners while preserving its public listener API and
  reset behavior.
- **`strip-telemetry-preconnects`** (default on, low risk): removes the
  `pixel.spotify.com` and `pixel-static.spotify.com` preconnect hints from
  `xpui/index.html`.
- **`disable-ubi-observer`** is now consistently default-on and its transform
  replaces the entire `startObserver()` method (anchored on `stopObserver()`)
  instead of truncating the method at the wrong brace.

### Flags

- Two Chromium flags added (`--disable-domain-reliability`, `--no-pings`),
  bringing the safe set to 17 flags.

### Verification (passive live checks + module harness)

- Runtime `1.6.0` active 16/16, `failed: []`; `awayAnimations` class active
  while launched minimized, toggling via `__xsoa.set` removes and restores it;
  `cssAnimationsPaused: true`, smart pacing at 30 fps unfocused.
- No pixel preconnect hints, no Sentry resources; patched
  `lottie-animation.js` served; Spicetify 2.46.7 and mods loaded with the
  extension filter off.
- Lottie module harness verified autoplay off, play/pause on intersection and
  focus changes, no replay after completion, and observer/listener cleanup.

## 2026-12-21 - runtime 1.5.0 (invasive pass)

### Runtime

- **Observer-driven image pipeline**: element sizes now come from a shared
  `ResizeObserver` and offscreen detection from an `IntersectionObserver`
  (`rootMargin: 300px 0px`), so tuning an image never calls
  `getBoundingClientRect()` / `clientWidth` synchronously. Reused `<img>`
  elements reuse their cached box, `decoding="async"` is set immediately on
  `src`, and the idle queue is gone. Downscaling, CDN host matching and
  `srcset` skipping are unchanged; sweeps still run at DOMContentLoaded, load
  and when the page becomes visible.
- **Telemetry upload stub** (`blockTelemetry`, default on): wraps `fetch` and
  `navigator.sendBeacon` to answer Sentry and Spotify pixel hosts plus the
  `melody` log endpoints (`/melody/(unauth/)?v1/msg/...`) locally with
  `202 Accepted`. Playback license URLs, app APIs and mod traffic pass through
  untouched. Counter: `telemetryBlocked`.
- **Away-time GC** (`gcHidden`, default on): 15 s after Spotify is hidden or
  unfocused, a single `window.gc()` runs when Chromium exposes it via
  `--js-flags=--expose-gc`. Focus/visibility changes cancel or reschedule the
  timer. Counter: `gcRuns`.
- Config version is now `4`; v3 configs keep their choices and fill in the two
  new defaults.

### Bundle patches and flags

- **`disable-sentry`** (default on, low risk): neutralizes Spotify's Sentry
  init in `xpui-modules.js` (anchored on the DSN + init pattern), so no error
  hooks, breadcrumbs or upload envelopes are installed.
- **`popper-cache-scrollable`** is now default on at low risk: caches
  floating-ui `isScrollable()` per element for 1 s instead of recomputing
  `getComputedStyle` up the ancestor chain on every probe. `popper-skip-scale`
  stays experimental/off.
- New launch flag `--js-flags=--expose-gc` (15 safe flags total).

### Trimmer

- **Unfocused trimming is now the default policy** (20 s delay): Spotify is
  eligible when it is minimized, hidden in the tray, covered or otherwise not
  foreground. `--no-unfocused` restores the minimized/tray-only behavior and
  is remembered; backup options carry `v: 2`, so existing pre-v2 backups
  migrate to the new default on the next `apply`.
- Existing daemons are restarted automatically when the options change, and
  the HKCU Run entry now includes `--unfocused`.

### Live verification (no benchmarks added)

- Runtime `1.5.0` active 15/15, `failed: []`; Spicetify + mods loaded;
  `window.gc` present; `gcRuns` incremented after minimizing; zero Sentry
  resources after reload.
- Image pipeline on a 1683px viewport: 620 images got async decoding, 116 got
  lazy loading, 6 were downscaled; no runtime image geometry reads.
- Trimmer (`pid` running with `--unfocused`): background yes, last pass freed
  1074 MB; Spotify working sets dropped to ~39 MB main / ~114 MB renderer.

## 2026-12-21 - runtime 1.4.0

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
