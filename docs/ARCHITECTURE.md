# Architecture

xSOA is a reversible performance layer for the Spotify desktop client on
Windows. It never modifies `Spotify.exe` or Spotify's native DLLs, and it never
rewrites Spicetify / Marketplace mod files. Instead it combines:

1. a browser-side runtime shim injected into `xpui/index.html`,
2. reversible configuration edits (Chromium flags, Spotify prefs, GPU prefs,
   shortcuts, autostart) with backups,
3. a small out-of-process memory trimmer.

xSOA itself is local: there is no daemon apart from the optional trimmer, no
network service, and xSOA does not send telemetry. The runtime does stub
Spotify's own telemetry uploads locally.

```
                 ┌──────────────────────────── xSOA repo ───────────────────────────┐
                 │ swift/Sources/xsoa → Swift CLI: apply, status, runtime, …       │
                 │ swift/Sources/XSOACore → patch engine, platforms, updater       │
                 │ src/runtime/xsoa-runtime.js → copied into Spotify's xpui/       │
                 │ src/trimmer/main.rs → compiled to bin/xsoa-trimmer.exe          │
                 └──────────────────────────────────────────────────────────────────┘
                                              │
              ┌───────────────────────────────┼────────────────────────────────┐
              ▼                               ▼                                ▼
   Spotify xpui/index.html        Spicetify config / Windows prefs     HKCU Run + trimmer.exe
   loads xsoa-runtime.js first    flags, GPU pref, shortcuts           trims when hidden/unfocused
```

## Runtime shim (`src/runtime/xsoa-runtime.js`)

The runtime is a single classic IIFE loaded as the first `<script>` in
`xpui/index.html`, before Spotify's own bundle and Spicetify extensions. It
checks `window.__xsoaRuntime` to stay idempotent, reads `localStorage` key
`xsoa:config`, and installs independent features through `install(name, fn)`.
A throwing feature is recorded in `window.__xsoa.failed`; all other features
still load.

Each feature is toggleable at runtime (`window.__xsoa.set(name, value)` or
`xsoa runtime set <key> <value>`) and persisted under `xsoa:config` with a
config version (`CFG_VERSION = 6` for runtime `1.7.0`). Migration rules are
narrow: pre-v2 configs get the one-time `extensionFilter` reset to opt-in; v2-v5
configs keep every user choice and simply fill in newer defaults (`rafCapUnfocused`
/ `rafCapBattery` for v2, `blockTelemetry` / `gcHidden` for v3,
`awayAnimations` for v4, `awayTimers` / `awayIntervalMs` for v5). The one
exception is `scrollNoop`: v1.6 wrote `true` for every profile, and idle
profiles showed its layout read cost more than the write it avoided, so v5 configs
get it reset to `false` once. Unknown or invalid values are clamped rather than
trusted.

### Feature ordering and interactions

The runtime installs features in this order (each checks its config flag):

1. **Console filter** wraps `console.log/info/debug` for known module prefixes
   (Spicy Lyrics, Marketplace, Spicetify) and applies a 5 s per-message burst
   limit for everything else.
2. **Telemetry upload stub** (`blockTelemetry`, default on) wraps `fetch` and
   `navigator.sendBeacon`; Sentry hosts, Spotify pixel hosts and
   `/melody/(unauth/)?v1/msg/...` log calls get a local `202 Accepted` response.
   Playback license requests, `license_url`, app APIs and mod traffic pass
   through untouched.
3. **Away-time GC** (`gcHidden`, default on) runs one `window.gc()` 15 s after
   the page becomes hidden or unfocused, cancelling if focus returns first.
   `window.gc` only exists because `--js-flags=--expose-gc` is in the safe
   launch flags; the feature is a no-op without it.
4. **Away-time interval throttle** (`awayTimers`, default on) wraps
   `setInterval` so callbacks for intervals shorter than `awayIntervalMs`
   (5 s) fire at most once per window while the page is hidden or unfocused.
   Auth, refresh and cache-cleanup timers are longer and stay untouched;
   `window.__xsoa.set('awayTimers', false)` restores native behavior.
5. **Spicy tuning** wraps `localStorage`/settings reads so Spicy sees a merged
   JSON view with its own frame cap on and developer logging off. Stored
   `SL:settings` bytes are never modified.
6. **rAF cap** is installed early so page and mod `requestAnimationFrame` calls
   go through it. Spicy's limiter is folded into the same effective cap so the
   two do not double-throttle.
7. **preconnect** hints warm the CDNs used by Spicy Lyrics and Marketplace.
8. **Extension filter** (off by default, empty block list by default) blocks
   only explicitly listed Marketplace extensions before they execute.
9. **ResizeObserver coalescing** flushes delivered entries once per native
   frame instead of once per callback.
10. **Scroll write no-ops** (now experimental/off) used to swallow
    `scrollLeft`/`scrollTop` writes that would not change the element's value.
    Idle profiles showed the preceding getter read forcing layout for ~400 ms
    per 5 s, so it is opt-in again via `xsoa runtime set scrollNoop on`.
11. **GPU hint** wraps `HTMLCanvasElement.getContext` to default WebGL contexts
    to `powerPreference: 'high-performance'`; it does not create its own context
    (the diagnostic `gpuName()` probe in the public API does, at most once).
12. **Safe CSS** adds a small stylesheet (disable smooth scrolling and backdrop
    blur) without touching mod stylesheets.
13. **Away-state CSS animation pause** (`awayAnimations`, default on) toggles
    the `xsoa-away` class on `<html>` when Spotify is hidden or unfocused; its
    stylesheet pauses `animation-play-state` on the tree and resumes on return.
    Focus, blur, visibilitychange and pageshow drive updates, and
    `window.__xsoa.set('awayAnimations', ...)` re-evaluates immediately.
14. **Long-task observer** (`longTasks`) records >50 ms tasks and exposes
    subscribers for the HUD and diagnostics.
15. **LoAF observer** (`loaf`) records long-animation-frame entries in a
    bounded ring for `xsoa loaf`, including script and style/layout time.
16. **Image pipeline** uses a filtered native `MutationObserver`
    (`attributeFilter: ['src']`) plus `ResizeObserver` + `IntersectionObserver`
    instead of wrapping global prototypes. It recognizes
    Spotify CDN hosts (including the newer `ab67616d0000aa54` 640 px variant),
    adds `decoding="async"`, `loading="lazy"` and low `fetchpriority`, and swaps
    small thumbnails to the right-sized CDN variant. The work is queued to one
    native frame after the src write instead of running inside React's render
    path; when an element's size is already cached, the 640 px URL is rewritten
    before the native write so the smaller asset is requested directly.
17. **HUD** mounts a shadow-DOM pill so its updates are invisible to page
    MutationObservers. It uses the native rAF captured at boot for its own
    frame counter, keeping its measurement independent of the capped page rAF.

### rAF pacing and smart pacing

At boot the runtime captures the native `requestAnimationFrame` /
`cancelAnimationFrame` before wrapping anything. `rafCap` (default `60`) is the
user-facing ceiling. The effective cap is recomputed from:

- `rafCap` (base; `0` disables pacing entirely),
- `rafCapUnfocused` (default `30`, `0` disables) when the document is hidden or
  `document.hasFocus()` is false,
- `rafCapBattery` (default `30`, `0` disables) when the Battery Status API is
  available and reports `charging === false`.

Smart pacing only ever lowers the cap; it can never push it above `rafCap`.
Focus, blur, `pageshow`, visibility changes, and battery `chargingchange`
refresh the value, which is checked in the next native frame. The ticker
computes a frame interval with tolerance for display jitter, skips catch-up
bursts after long stalls, and reuses callback maps and a hoisted callback
runner to keep the hot path allocation-light. Frame flush cost goes into a
120-entry ring buffer used for the HUD/report p95.

Because Sentry's BrowserApiErrors wraps `requestAnimationFrame` after
Spotify boots, the runtime keeps its guard in `window.__xsoaRafInstalled` and
its canonical wrappers in `window.__xsoaRaf` / `window.__xsoaCancelRaf`
instead of relying on an expando property that Sentry's clone can lose.
`cancelAnimationFrame` still removes pending or same-frame callbacks, and a
throwing callback is rethrown asynchronously so one mod cannot break the
whole frame batch.

### Image pipeline details

Spotify cover art URLs encode a size prefix (`ab67616d00004851` = 64 px,
`ab67616d00001e02` = 300 px, `ab67616d0000b273` = 640 px). For small elements
(<= 320 CSS px, with physical-size thresholds) the runtime preloads the smaller
variant and swaps `src` on load to avoid a blank frame. Only known Spotify CDN
hosts are rewritten; elements with `srcset` are skipped; large art is left at
full resolution.

Sizes come from a shared `ResizeObserver` (cached on the element so a reused
`<img>` is tuned immediately when `src` changes) and offscreen status from an
`IntersectionObserver` with a 300 px root margin. `loading="lazy"` is applied to
small images only once they are observed far offscreen, so visible art is never
deferred. `decoding="async"` is set directly in the `src` hook. Nothing in this
path calls `getBoundingClientRect`, `clientWidth` or `clientHeight` in normal
Chromium builds, so image tuning cannot force style/layout on Spotify's tree.
Disconnected images are unobserved on a 30 s cleanup interval (stopped when the
observed set empties), and a visibilitychange sweep catches parser/`innerHTML`
images and re-observes reused ones.

### Diagnostics and control surface

`window.__xsoa` exposes:

- `version`, `cfg`, `stats`, `active`, `failed`
- `set(name, value)`, `rafInfo()`, `spicyInfo()`, `report()`
- `hud.show()/hide()`, `setSpicyFps(n)`, `loaf(from)`, `blockExtension(...)`

The CLI `xsoa runtime`, `xsoa spicy`, and `xsoa mods` commands query this API
over the local Chromium DevTools socket (port 8088). No benchmark is required
to see state; counters are passive.

## Patch and backup model

`swift/Sources/XSOACore/Patches.swift` describes each patch with an id, risk
level, default state, target file, and a pure transform. Patches are applied in
`xpui/` and always write a backup under `.xsoa-backup/` first. The runtime patch only inserts a
`<script src="xsoa-runtime.js">` tag and copies the built runtime file; if the
tag already exists it is a no-op, which keeps `xsoa apply` idempotent.

Default-on patches are the runtime shim, deferred Marketplace loader, UBI
highlight observer off (medium risk, stops React fiber rescans on DOM changes),
UBI impression tracking off (no 1 s poll and a no-op `addToObservableEntities`,
so no per-element IntersectionObserver/entity maps), event-driven focus
tracking, Lottie offscreen pause, telemetry preconnect stripping, deferred
route-chunk prefetch in `xpui-snapshot.js`, `disable-sentry` (early-returns from
`xpui-modules.js` Sentry init so no error hooks or envelopes are created) and
`popper-cache-scrollable` (1 s per-element cache of floating-ui `isScrollable()`),
frame-coalesced OverlayScrollbars updates, away-time React Query notification
batching (1 s, flushed on focus) and frame-coalesced React Aria top-layer
MutationObserver callbacks, and `react-scheduler-away-gate` (React MessagePort
work at 10 Hz while away, flushed on focus). The scheduling patches are medium
risk
but preserve ordering/cleanup semantics and were verified live. The
`experimental` Popper-scale/no-animation patches are opt-in. `xsoa apply`
runs every non-experimental patch; `xsoa optimize` without `--all` runs the
default-on subset. Patches that no longer match a new Spotify bundle are skipped
without failing `apply`.

`xsoa restore` removes injected files/tags, restores patched originals from
backup, removes managed flags/preferences, restores shortcuts/autostart, and
stops/removes the trimmer registration. Generated artifacts (`bin/`,
`benchmarks/`, `.xsoa-backup/`) are git-ignored.

## Trimmer (`src/trimmer/main.rs`)

The trimmer is a single-file Rust program compiled locally with `rustc`
(`opt-level=s`, `panic=abort`, stripped) using raw Win32 FFI and no crates. It
is built as a Windows GUI-subsystem binary (`#![windows_subsystem = "windows"]`)
so it needs no console window and no script launcher. `swift/Sources/XSOACore/Trimmer.swift`
reads process/state/autostart status; HKCU Run registration at
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\xSOA-Trimmer` is managed by
the existing per-user entry and reported by `xsoa trimmer`.

Daemon mode polls window/foreground state. It trims when Spotify has no
foreground window continuously for `delaySec` (default 20 s): by default that
includes minimized, hidden in tray, covered/occluded and merely unfocused
(`--unfocused` is on by default). `--no-unfocused` restores the minimized/tray
only policy and is remembered in the backup options; pre-v2 backups without
`v: 2` migrate to the new default on the next `apply`. Trimming enumerates
Spotify's own process tree, compares each process working set against a
per-role cap, calls `EmptyWorkingSet`, and records per-process before/after MB
plus aggregate `passes`, `trims`, `freedMB`, `lastFreedMB`, and `lastPassAtMs`
in a heartbeat state file (`%LOCALAPPDATA%\xSOA\trimmer-state.json`).
`xsoa trimmer status` reads that file plus the autostart value, and
`xsoa trim` performs a one-shot forced pass.

Legacy installs that registered `wscript.exe "...xsoa-trimmer-hidden.vbs"` are
recognized for cleanup: enabling rewrites the Run value to the exe and
deletes the VBS; disabling/restoring removes both the registration and any
leftover VBS. No code or limits are injected into Spotify processes.

## Constraints that shape the design

- **Do not break Spicetify or mods.** No mod files are rewritten while in use;
  Spicy tuning is a read-time merge; the extension filter is opt-in with an
  empty default list; CSS is additive and minimal.
- **Do not disable auto-updates** or throttle background rendering at the
  Chromium flag level.
- **Reversible by default.** Every state-changing command writes a backup or
  a restorable preference; `xsoa restore` is the single undo path.
- **Low steady-state cost.** Batched image tuning (no synchronous layout reads
  inside React render), bounded console dedupe maps, reused rAF maps,
  event-driven focus tracking instead of polling, short intervals throttled
  while away, offscreen/unfocused animation pausing for Lottie and CSS
  keyframes, a GC that only fires after focus is lost, and a trimmer that sleeps
  while Spotify is foreground. Scroll-write interception was removed from the
  defaults after idle profiles showed its getter forcing layout.

Spotify prefs edits are limited to enabling hardware acceleration
(`ui.hardware_acceleration=true`); it lives in the backed-up prefs file and is
restored by `xsoa restore`.
