# Architecture

xSOA is a non-invasive performance layer for the Spotify desktop client on
Windows. It never patches `Spotify.exe`, Spotify's native DLLs, or Spicetify /
Marketplace mod files while they are running. Instead it combines:

1. a browser-side runtime shim injected into `xpui/index.html`,
2. reversible configuration edits (Chromium flags, Spotify prefs, GPU prefs,
   shortcuts, autostart) with backups,
3. a small out-of-process memory trimmer.

Everything is local. There is no daemon apart from the optional trimmer, no
network service, and no telemetry.

```
                 ┌──────────────────────────── xSOA repo ───────────────────────────┐
                 │ src/cli.mjs  → commands: apply, status, runtime, trimmer, …      │
                 │ src/apply.mjs → orchestrates independent, reversible steps       │
                 │ src/patches.mjs → index.html runtime <script> + optional bundle  │
                 │ src/runtime/xsoa-runtime.js → copied into Spotify's xpui/        │
                 │ src/trimmer/main.rs → compiled to bin/xsoa-trimmer.exe           │
                 └──────────────────────────────────────────────────────────────────┘
                                              │
              ┌───────────────────────────────┼────────────────────────────────┐
              ▼                               ▼                                ▼
   Spotify xpui/index.html        Spicetify config / Windows prefs     HKCU Run + trimmer.exe
   loads xsoa-runtime.js first    flags, GPU pref, shortcuts           trims only when hidden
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
config version (`CFG_VERSION = 3` for runtime `1.4.0`). Migration rules are
narrow: pre-v2 configs get the one-time `extensionFilter` reset to opt-in; v2
configs keep every user choice and simply fill in the new smart-pacing
defaults. Unknown or invalid values are clamped rather than trusted.

### Feature ordering and interactions

The runtime installs features in this order (each checks its config flag):

1. **Console filter** wraps `console.log/info/debug` for known module prefixes
   (Spicy Lyrics, Marketplace, Spicetify) and applies a 5 s per-message burst
   limit for everything else.
2. **Spicy tuning** wraps `localStorage`/settings reads so Spicy sees a merged
   JSON view with its own frame cap on and developer logging off. Stored
   `SL:settings` bytes are never modified.
3. **rAF cap** is installed early so page and mod `requestAnimationFrame` calls
   go through it. Spicy's limiter is folded into the same effective cap so the
   two do not double-throttle.
4. **preconnect** hints warm the CDNs used by Spicy Lyrics and Marketplace.
5. **Extension filter** (off by default, empty block list by default) blocks
   only explicitly listed Marketplace extensions before they execute.
6. **ResizeObserver coalescing** flushes delivered entries once per native
   frame instead of once per callback.
7. **Scroll write no-ops** swallow `scrollLeft`/`scrollTop` writes that would
   not change the element's value.
8. **GPU hint** wraps `HTMLCanvasElement.getContext` to default WebGL contexts
   to `powerPreference: 'high-performance'`; it does not create its own context
   (the diagnostic `gpuName()` probe in the public API does, at most once).
9. **Safe CSS** adds a small stylesheet (disable smooth scrolling and backdrop
   blur) without touching mod stylesheets.
10. **Long-task observer** (`longTasks`) records >50 ms tasks and exposes
    subscribers for the HUD and diagnostics.
11. **LoAF observer** (`loaf`) records long-animation-frame entries in a
    bounded ring for `xsoa loaf`, including script and style/layout time.
12. **Image pipeline** hooks `HTMLImageElement.src` / `setAttribute('src')` and
    runs a budgeted idle queue: recognizes Spotify CDN hosts, swaps small
    thumbnails from 640 px to the right-sized CDN variant via preload, and adds
    `decoding="async"`, `loading="lazy"`, and low `fetchpriority`.
13. **HUD** mounts a shadow-DOM pill so its updates are invisible to page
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
full resolution. Attr tuning is limited to connected elements with a nonzero
box.

### Diagnostics and control surface

`window.__xsoa` exposes:

- `version`, `cfg`, `stats`, `active`, `failed`
- `set(name, value)`, `rafInfo()`, `spicyInfo()`, `report()`
- `hud.show()/hide()`, `setSpicyFps(n)`, `loaf(from)`, `blockExtension(...)`

The CLI `xsoa runtime`, `xsoa spicy`, and `xsoa mods` commands query this API
over the local Chromium DevTools socket (port 8088). No benchmark is required
to see state; counters are passive.

## Patch and backup model

`src/patches.mjs` describes each patch with an id, risk level, default state,
target file, and a pure transform. Patches are applied in `xpui/` and always
write a backup under `.xsoa-backup/` first. The runtime patch only inserts a
`<script src="xsoa-runtime.js">` tag and copies the built runtime file; if the
tag already exists it is a no-op, which keeps `xsoa apply` idempotent. The
optional "experimental" patches are disabled by default and never needed for
the runtime.

`xsoa restore` removes injected files/tags, restores patched originals from
backup, removes managed flags/preferences, restores shortcuts/autostart, and
stops/removes the trimmer registration. Generated artifacts (`bin/`,
`benchmarks/`, `.xsoa-backup/`) are git-ignored.

## Trimmer (`src/trimmer/main.rs` + `src/trimmer.mjs`)

The trimmer is a single-file Rust program compiled locally with `rustc`
(`opt-level=s`, `panic=abort`, stripped) using raw Win32 FFI and no crates. It
is built as a Windows GUI-subsystem binary (`#![windows_subsystem = "windows"]`)
so it needs no console window and no script launcher. `src/trimmer.mjs`
handles building, spawning, status, and HKCU Run registration at
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\xSOA-Trimmer`.

Daemon mode polls window/foreground state. It only trims when Spotify has no
foreground window (minimized or hidden in tray) continuously for `delaySec`
(default 20 s), and optionally also when unfocused (`--unfocused`, off by
default). Trimming enumerates Spotify's own process tree, compares each
process working set against a per-role cap, calls `EmptyWorkingSet`, and
records per-process before/after MB plus aggregate `passes`, `trims`,
`freedMB`, `lastFreedMB`, and `lastPassAtMs` in a heartbeat state file
(`%LOCALAPPDATA%\xSOA\trimmer-state.json`). `xsoa trimmer status` reads that
file plus the autostart value, and `xsoa trim --budget` performs a one-shot
budgeted pass.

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
- **Low steady-state cost.** Idle-time budgeting for images, bounded console
  dedupe maps, reused rAF maps, and a trimmer that sleeps while Spotify is
  active.
