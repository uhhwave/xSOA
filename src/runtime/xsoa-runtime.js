/*
 * xSOA runtime — a pre-boot performance layer for Spotify.
 *
 * Loaded as the very first script in xpui/index.html, before Spotify's own
 * bundle, so it can intercept the APIs that Spotify, Spicetify and the
 * extensions all use.
 *
 * Every feature is:
 *   - independent (one failing feature never disables the others),
 *   - toggleable at runtime (`__xsoa.set('name', false)`),
 *   - persisted in localStorage under `xsoa:config`,
 *   - fully removed by `xsoa restore` (the file and the <script> tag go away).
 *
 * Nothing here touches Spotify's native code, its bundle, or any mod's files.
 */
(function () {
  'use strict';

  if (window.__xsoaRuntime) return;

  var VERSION = '1.3.0';
  var CFG_VERSION = 2;
  var STORAGE_KEY = 'xsoa:config';
  var BLOCKED_KEY = 'xsoa:blocked-ext';

  /* Captured before any xSOA wrapper so internal plumbing (HUD frame
     counter, ResizeObserver flush) keeps running at native refresh rate. */
  var nativeRaf =
    typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : null;
  var nativeCancelRaf =
    typeof window.cancelAnimationFrame === 'function'
      ? window.cancelAnimationFrame.bind(window)
      : null;

  var DEFAULTS = {
    /* drop the per-frame debug logging that some mods leave enabled */
    consoleFilter: true,
    /* coalesce ResizeObserver delivery to one batch per frame */
    resizeObserver: true,
    /* skip scrollLeft/scrollTop writes that would not change anything */
    scrollNoop: true,
    /* ask the GPU driver for the discrete adapter on WebGL contexts */
    gpuHint: true,
    /* small, safe stylesheet: no smooth scrolling, no backdrop blur */
    css: true,
    backdrop: true,
    /* cap page JS animation frames (0 = off); Spicy's own limiter is folded in
       when this is active so the two caps never double-throttle each other */
    rafCap: 60,
    /* warm DNS/TLS for the CDNs Spicy and the Marketplace extensions use */
    preconnect: true,
    /* in-app performance pill (shadow DOM, invisible to page observers) */
    hud: true,
    /* tune Spicy Lyrics on load: built-in frame cap on + developer logging off */
    spicyTune: true,
    spicyFps: 60,
    /* optional: block selected Marketplace extensions before they execute */
    extensionFilter: false,
    /* swap 640px cover art for the right-sized CDN variant on thumbnails */
    imgDownscale: true
  };

  // Marketplace extensions are injected as <script> tags after the page loads.
  // Blocking is strictly opt-in (`xsoa mods block <name>`); the default list is
  // empty so every installed mod - including Spicy Lyrics - loads normally.
  var DEFAULT_BLOCKED = [];
  var blockedExt = DEFAULT_BLOCKED.slice();
  try {
    var savedExt = JSON.parse(localStorage.getItem(BLOCKED_KEY) || 'null');
    if (Array.isArray(savedExt)) {
      blockedExt = savedExt.filter(function (item) {
        return typeof item === 'string' && item.length > 0;
      });
    }
  } catch (e) {}

  var cfg = {};
  for (var key in DEFAULTS) cfg[key] = DEFAULTS[key];
  var migratedCfg = false;
  try {
    var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (var k in DEFAULTS) {
        if (!(k in saved)) continue;
        if (typeof DEFAULTS[k] === 'number') {
          var num = Number(saved[k]);
          if (isFinite(num)) cfg[k] = num;
        } else {
          cfg[k] = !!saved[k];
        }
      }
      /* v1 shipped with extensionFilter defaulting to on; v2+ makes it opt-in.
         Only migrate old configs so later keys never reset user choices. */
      if (!saved.v || saved.v < 2) {
        cfg.extensionFilter = false;
        migratedCfg = true;
      }
    }
  } catch (e) {}
  cfg.spicyFps = clampFps(cfg.spicyFps);
  cfg.rafCap = clampRafCap(cfg.rafCap);
  cfg.v = CFG_VERSION;

  var active = [];
  var failed = [];
  var stats = {
    suppressed: 0,
    roCoalesced: 0,
    scrollSkipped: 0,
    imagesDownscaled: 0,
    extensionsBlocked: 0,
    blockedHits: {},
    spicySettingsMerged: 0,
    rafCallbacksRun: 0,
    rafFramesDeferred: 0,
    longTasks: 0,
    longTaskMax: 0,
    longTaskTotal: 0,
    startedAt: Date.now()
  };

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  if (migratedCfg) save();

  function saveBlocked() {
    try {
      localStorage.setItem(BLOCKED_KEY, JSON.stringify(blockedExt));
    } catch (e) {}
  }

  function install(name, fn) {
    try {
      fn();
      active.push(name);
    } catch (e) {
      failed.push(name + ': ' + ((e && e.message) || String(e)));
    }
  }

  /* ------------------------------------------------------------------ *
   * 1. Console noise filter
   * ------------------------------------------------------------------ */

  /* Spicy Lyrics' Logger prefixes every message with `%c[spicy-lyrics]`
     (plus an optional ` (Channel)`), and its debug channel is gated on the
     user's Developer Mode setting. With that on, the virtualizer alone
     emits thousands of messages ("Visible window updated", "Remeasure pass
     started", ...). Each one is formatted, copied across the renderer /
     browser IPC boundary and written to chrome_debug.log. */
  var NOISE_PREFIX = /^%c\[spicy-lyrics\]|^\[(spicy[- ]?lyrics|lyrics virtualizer|animation frame)\]/i;

  function isNoise(args) {
    var first = args[0];
    if (typeof first !== 'string') return false;
    return NOISE_PREFIX.test(first);
  }

  install('consoleFilter', function () {
    if (!cfg.consoleFilter) return;
    ['log', 'info', 'debug'].forEach(function (level) {
      var original = console[level];
      if (typeof original !== 'function' || original.__xsoa) return;
      var wrapped = function () {
        if (isNoise(arguments)) {
          stats.suppressed++;
          return;
        }
        return original.apply(console, arguments);
      };
      wrapped.__xsoa = true;
      console[level] = wrapped;
    });
  });

  /* ------------------------------------------------------------------ *
   * 1c. Spicy Lyrics tuning
   *
   * Spicy ships a built-in frame limiter (Settings > Performance > Limit
   * Frame Rate) that throttles its shared Animation Frame scheduler - the
   * loop that drives lyric interpolation, background redraws, scrolling and
   * seasonal effects. It is off by default, so on a 144 Hz panel Spicy
   * animates at 144 fps. Developer Mode is also on in this profile, which
   * turns on verbose message formatting around the virtualizer.
   *
   * xSOA overrides those two settings at read time by wrapping
   * localStorage.getItem('SL:settings'), before Marketplace imports Spicy.
   * Nothing on disk is modified: remove the runtime and Spicy sees the
   * user's stored settings again. The tuned values appear in Spicy's own
   * Settings UI and are merged when Spicy saves settings.
   * ------------------------------------------------------------------ */

  var SPICY_SETTINGS_KEY = 'SL:settings';
  var nativeStorageGet = typeof Storage === 'function' && Storage.prototype ? Storage.prototype.getItem : null;
  var spicyCache = { valid: false, raw: null, fps: 0, rafCap: 0, tuned: null, changed: false };

  function clampFps(value) {
    var n = Number(value);
    if (!isFinite(n)) n = 60;
    return Math.min(240, Math.max(15, Math.round(n)));
  }

  function clampRafCap(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return 0;
    return Math.min(240, Math.max(15, Math.round(n)));
  }

  function readSpicyRaw() {
    if (typeof nativeStorageGet !== 'function') return null;
    try {
      return nativeStorageGet.call(window.localStorage, SPICY_SETTINGS_KEY);
    } catch (e) {
      return null;
    }
  }

  function spicyTunedJson(raw, countRead) {
    var fps = clampFps(cfg.spicyFps);
    var rafCap = clampRafCap(cfg.rafCap);
    if (
      spicyCache.valid &&
      spicyCache.raw === raw &&
      spicyCache.fps === fps &&
      spicyCache.rafCap === rafCap
    ) {
      if (spicyCache.changed && countRead) stats.spicySettingsMerged++;
      return spicyCache.tuned;
    }
    var data = {};
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
      } catch (e) {
        spicyCache = { valid: true, raw: raw, fps: fps, rafCap: rafCap, tuned: raw, changed: false };
        return raw;
      }
    }
    var changed = false;
    var savedCap = Number(data.animationFpsCap);
    var hasOwnCap = data.animationFpsCapEnabled === true && isFinite(savedCap) && savedCap >= 15 && savedCap <= 240;
    var desiredCap = hasOwnCap ? clampFps(savedCap) : fps;
    if (rafCap > 0 && rafCap <= desiredCap) {
      /* The global xSOA rAF cap is at least as tight as Spicy's own limiter.
         Disable Spicy's inner limiter in the effective view only, otherwise
         both limiters drop alternate frames and Spicy falls to ~30 fps. */
      if (data.animationFpsCapEnabled !== false) {
        data.animationFpsCapEnabled = false;
        changed = true;
      }
    } else if (!hasOwnCap) {
      /* No saved cap yet (default is off): turn on ours. If the user has
         already configured a cap in Spicy's UI, leave their value alone. */
      if (data.animationFpsCapEnabled !== true) {
        data.animationFpsCapEnabled = true;
        changed = true;
      }
      if (Number(data.animationFpsCap) !== fps) {
        data.animationFpsCap = fps;
        changed = true;
      }
    }
    if (data.developerMode !== false) {
      data.developerMode = false;
      changed = true;
    }
    var result = changed ? JSON.stringify(data) : raw;
    spicyCache = { valid: true, raw: raw, fps: fps, rafCap: rafCap, tuned: result, changed: changed };
    if (changed && countRead) stats.spicySettingsMerged++;
    return result;
  }

  install('spicyTune', function () {
    if (typeof nativeStorageGet !== 'function' || nativeStorageGet.__xsoa) return;
    var wrappedGet = function (key) {
      var value = nativeStorageGet.call(this, key);
      if (cfg.spicyTune && key === SPICY_SETTINGS_KEY) return spicyTunedJson(value, true);
      return value;
    };
    wrappedGet.__xsoa = true;
    Storage.prototype.getItem = wrappedGet;
  });

  /* ------------------------------------------------------------------ *
   * 1d. Global animation-frame pacing (default 60 fps)
   *
   * On a 144 Hz panel every requestAnimationFrame loop runs 144 times a
   * second, including Spotify's progress/scroll animation helpers, Spicy's
   * outer scheduler and every mod. Most of that work is invisible at 60 fps.
   *
   * xSOA delivers callbacks on a monotonic 60 fps schedule instead of
   * blindly every display refresh. It tracks the display frame interval so
   * the 60 fps slots map cleanly to 1/2/3-frame steps on 60/120/144/165/240
   * Hz panels (averaging 60 fps without drift). The wrapper only touches
   * requestAnimationFrame/cancelAnimationFrame; CSS/compositor animations
   * still run at full display refresh rate.
   *
   * When Spicy tuning is on and Spicy's own limiter is at least as loose as
   * this cap, spicyTunedJson turns Spicy's inner limiter off in the
   * effective settings so the two limiters do not double-throttle.
   * ------------------------------------------------------------------ */

  install('rafCap', function () {
    if (typeof nativeRaf !== 'function' || typeof nativeCancelRaf !== 'function') return;
    if (window.requestAnimationFrame.__xsoa) return;
    var pending = new Map();
    var running = null;
    var nextId = 1;
    var nativeId = 0;
    var lastNativeTs = 0;
    var frameMs = 0;
    var nextDue = null;
    var lastCap = -1;

    function schedule() {
      if (!nativeId) nativeId = nativeRaf(tick);
    }

    function flush(ts) {
      var batch = pending;
      pending = new Map();
      running = batch;
      /* Callbacks cancelled by an earlier callback in this same frame are
         removed from the map before forEach reaches them. */
      batch.forEach(function (callback) {
        stats.rafCallbacksRun++;
        try {
          callback(ts);
        } catch (err) {
          setTimeout(function () {
            throw err;
          }, 0);
        }
      });
      if (running === batch) running = null;
    }

    function tick(ts) {
      nativeId = 0;
      if (!pending.size) return;
      if (lastNativeTs > 0) {
        var dt = ts - lastNativeTs;
        if (dt > 0 && dt < 100) frameMs = frameMs ? frameMs * 0.9 + dt * 0.1 : dt;
      }
      lastNativeTs = ts;

      var cap = clampRafCap(cfg.rafCap);
      var shouldFlush = true;
      if (cap > 0) {
        var interval = 1000 / cap;
        if (cap !== lastCap || nextDue === null) {
          lastCap = cap;
          nextDue = ts;
        }
        var tolerance = frameMs ? Math.min(frameMs * 0.45, interval * 0.45) : 2;
        if (ts + tolerance >= nextDue) {
          var expected = nextDue + interval;
          /* after a long stall do not fire a burst of catch-up frames */
          nextDue = expected < ts - interval ? ts + interval : expected;
        } else {
          shouldFlush = false;
          stats.rafFramesDeferred++;
        }
      } else {
        lastCap = 0;
        nextDue = null;
      }

      if (shouldFlush) flush(ts);
      if (pending.size) schedule();
    }

    var wrappedRaf = function (callback) {
      if (typeof callback !== 'function') return nativeRaf(callback);
      var id = nextId++;
      pending.set(id, callback);
      schedule();
      return id;
    };
    wrappedRaf.__xsoa = true;

    var wrappedCancel = function (id) {
      if (!pending.delete(id)) {
        if (running) running.delete(id);
        return;
      }
      if (!pending.size && nativeId) {
        nativeCancelRaf(nativeId);
        nativeId = 0;
      }
    };

    window.requestAnimationFrame = wrappedRaf;
    window.cancelAnimationFrame = wrappedCancel;
  });

  /* ------------------------------------------------------------------ *
   * 1e. Preconnect hints for extension CDNs
   * ------------------------------------------------------------------ */

  install('preconnect', function () {
    if (!cfg.preconnect) return;
    var parent = document.head || document.documentElement;
    if (!parent) return;
    var hosts = ['https://cdn.jsdelivr.net', 'https://api.spicylyrics.org'];
    for (var i = 0; i < hosts.length; i++) {
      var link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = hosts[i];
      link.crossOrigin = 'anonymous';
      parent.appendChild(link);
    }
  });

  /* ------------------------------------------------------------------ *
   * 1b. Extension filter (optional Marketplace extension blocking)
   *
   * Opt-in only (`xsoa mods block <pattern>`), default off. When enabled it
   * skips matching Marketplace <script> tags at insertion, leaving the mod
   * installed and re-enableable with `xsoa mods unblock <pattern>`.
   * ------------------------------------------------------------------ */

  function blockedMatch(src) {
    var low = String(src || '').toLowerCase();
    for (var i = 0; i < blockedExt.length; i++) {
      var pat = blockedExt[i].toLowerCase();
      if (pat && low.indexOf(pat) !== -1) return blockedExt[i];
    }
    return null;
  }

  function blockedScript(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'SCRIPT') return false;
    var src = node.src || (node.getAttribute && node.getAttribute('src')) || '';
    if (!src) return false;
    var hit = blockedMatch(src);
    if (!hit) return false;
    stats.extensionsBlocked++;
    stats.blockedHits[hit] = (stats.blockedHits[hit] || 0) + 1;
    try {
      node.setAttribute('data-xsoa-blocked', hit);
    } catch (e) {}
    return true;
  }

  install('extensionFilter', function () {
    if (!cfg.extensionFilter) return;
    if (typeof Node !== 'function' || !Node.prototype) return;
    var proto = Node.prototype;
    var nativeAppend = proto.appendChild;
    var nativeInsert = proto.insertBefore;
    if (typeof nativeAppend !== 'function') return;

    var wrappedAppend = function (child) {
      if (cfg.extensionFilter && blockedScript(child)) return child;
      return nativeAppend.call(this, child);
    };
    wrappedAppend.__xsoa = true;
    proto.appendChild = wrappedAppend;

    if (typeof nativeInsert === 'function') {
      var wrappedInsert = function (child, ref) {
        if (cfg.extensionFilter && blockedScript(child)) return child;
        return nativeInsert.call(this, child, ref);
      };
      wrappedInsert.__xsoa = true;
      proto.insertBefore = wrappedInsert;
    }
  });

  /* ------------------------------------------------------------------ *
   * 2. ResizeObserver coalescing
   *
   * Spotify's OverlayScrollbars, Spicy Lyrics' virtualizer and Spicetify
   * all run their own ResizeObserver. When a callback writes layout that
   * resizes an observed element, Chromium reports
   * "ResizeObserver loop completed with undelivered notifications" and
   * re-runs the whole cycle inside the same frame. Delivering one merged
   * batch per frame breaks that cycle and collapses duplicate entries.
   * ------------------------------------------------------------------ */

  install('resizeObserver', function () {
    if (!cfg.resizeObserver) return;
    var Native = window.ResizeObserver;
    if (!Native || Native.__xsoa) return;

    function Wrapped(callback) {
      var self = this;
      var pending = new Map();
      var scheduled = false;
      var disconnected = false;

      var native = new Native(function (entries) {
        if (disconnected) return;
        for (var i = 0; i < entries.length; i++) {
          pending.set(entries[i].target, entries[i]);
          stats.roCoalesced++;
        }
        if (scheduled) return;
        scheduled = true;
        var flush = function () {
          scheduled = false;
          if (disconnected || pending.size === 0) return;
          var batch = [];
          pending.forEach(function (entry) {
            batch.push(entry);
          });
          pending.clear();
          try {
            callback.call(self, batch, self);
          } catch (err) {
            /* re-throw out of band so it surfaces like a normal observer error */
            setTimeout(function () {
              throw err;
            }, 0);
          }
        };
        /* rAF is paused while the window is hidden; fall back to a task then.
           Use the captured native rAF so observer delivery stays aligned to
           display refreshes instead of the optional page-wide rAF cap. */
        if (document.hidden || !nativeRaf) setTimeout(flush, 0);
        else nativeRaf(flush);
      });

      this.observe = function (target, options) {
        disconnected = false;
        return native.observe(target, options);
      };
      this.unobserve = function (target) {
        pending.delete(target);
        return native.unobserve(target);
      };
      this.disconnect = function () {
        disconnected = true;
        pending.clear();
        return native.disconnect();
      };
    }

    Wrapped.prototype = Native.prototype;
    Wrapped.__xsoa = true;
    window.ResizeObserver = Wrapped;
  });

  /* ------------------------------------------------------------------ *
   * 3. No-op scroll writes
   *
   * OverlayScrollbars detects RTL/clamping by writing scrollLeft three
   * times and reading in between (0 -> max -> -max -> restore). Blink
   * already early-returns on an equal value, but the write still walks
   * the scroll-offset path and can dirty scroll-linked effects. An exact
   * equality check before the write costs one cheap getter.
   * ------------------------------------------------------------------ */

  install('scrollNoop', function () {
    if (!cfg.scrollNoop) return;
    ['scrollLeft', 'scrollTop'].forEach(function (prop) {
      var descriptor = Object.getOwnPropertyDescriptor(Element.prototype, prop);
      if (!descriptor || typeof descriptor.set !== 'function') return;
      Object.defineProperty(Element.prototype, prop, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: descriptor.get,
        set: function (value) {
          var current;
          try {
            current = descriptor.get.call(this);
          } catch (e) {
            return descriptor.set.call(this, value);
          }
          if (current === value) {
            stats.scrollSkipped++;
            return;
          }
          return descriptor.set.call(this, value);
        }
      });
    });
  });

  /* ------------------------------------------------------------------ *
   * 4. GPU hint for WebGL canvases
   *
   * On hybrid laptops Chromium may create a WebGL context on the
   * integrated adapter. Spicy Lyrics' animated background is WebGL and
   * was the single largest GPU consumer. Asking for the high-performance
   * adapter does not change rendering, only which GPU does it.
   * ------------------------------------------------------------------ */

  install('gpuHint', function () {
    if (!cfg.gpuHint) return;
    var original = HTMLCanvasElement.prototype.getContext;
    if (typeof original !== 'function' || original.__xsoa) return;
    var wrapped = function (type, attributes) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        var next = {};
        if (attributes) for (var k in attributes) next[k] = attributes[k];
        if (!next.powerPreference) next.powerPreference = 'high-performance';
        return original.call(this, type, next);
      }
      return original.apply(this, arguments);
    };
    wrapped.__xsoa = true;
    HTMLCanvasElement.prototype.getContext = wrapped;
  });

  /* ------------------------------------------------------------------ *
   * 5. Stylesheet
   * ------------------------------------------------------------------ */

  install('css', function () {
    if (!cfg.css) return;
    var rules = [];
    /* Spotify sets `scroll-behavior: smooth` in places; it turns every
       programmatic scroll into an animation that forces layout each frame. */
    rules.push('html,body{scroll-behavior:auto!important}');
    if (cfg.backdrop) {
      /* A backdrop-filter forces the compositor to re-blur everything that
         scrolls underneath it, every frame. Spotify uses it on overlays and
         the now-playing bar. */
      rules.push(
        '*,*::before,*::after{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}'
      );
    }
    var style = document.createElement('style');
    style.id = 'xsoa-style';
    style.textContent = rules.join('\n');
    (document.head || document.documentElement).appendChild(style);
  });

  /* ------------------------------------------------------------------ *
   * 6. Long-task recording (also feeds `xsoa monitor`)
   * ------------------------------------------------------------------ */

  var longTaskSubs = [];
  var longTaskObserver = null;

  function addLongTaskSub(sub) {
    if (typeof sub === 'function') longTaskSubs.push(sub);
    if (longTaskObserver || typeof PerformanceObserver !== 'function') return;
    try {
      longTaskObserver = new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        var now = performance.now();
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          stats.longTasks++;
          if (entry.duration > stats.longTaskMax) stats.longTaskMax = entry.duration;
          stats.longTaskTotal += entry.duration;
          if (window.__xsoaLongTasks) {
            window.__xsoaLongTasks.push({
              start: Math.round(entry.startTime),
              duration: Math.round(entry.duration)
            });
          }
        }
        if (window.__xsoaLongTasks && window.__xsoaLongTasks.length > 5000) {
          window.__xsoaLongTasks.splice(0, window.__xsoaLongTasks.length - 5000);
        }
        for (var s = 0; s < longTaskSubs.length; s++) {
          try {
            longTaskSubs[s](entries, now);
          } catch (e) {}
        }
      });
      longTaskObserver.observe({ entryTypes: ['longtask'] });
    } catch (e) {
      longTaskObserver = null;
    }
  }

  install('longTasks', function () {
    window.__xsoaLongTasks = window.__xsoaLongTasks || [];
    addLongTaskSub();
  });

  /* ------------------------------------------------------------------ *
   * 6b. Long animation frame attribution (passive)
   *
   * Chromium's `long-animation-frame` entries carry the scripts that ran
   * in each >50 ms frame plus how much of it was style/layout work. Kept
   * as a bounded ring so `xsoa monitor` can report what janks without
   * attaching the DevTools CPU profiler (which itself costs frames).
   * ------------------------------------------------------------------ */

  var loafEntries = [];

  function loafReport(fromIndex) {
    fromIndex = Math.max(0, Math.floor(Number(fromIndex) || 0));
    var slice = loafEntries.slice(fromIndex);
    var total = 0;
    var max = 0;
    var blocking = 0;
    var styleLayout = 0;
    var scripts = {};
    var invocations = {};
    for (var i = 0; i < slice.length; i++) {
      var entry = slice[i];
      total += entry.duration;
      if (entry.duration > max) max = entry.duration;
      blocking += entry.blocking;
      styleLayout += entry.styleLayoutMs;
      for (var j = 0; j < entry.scripts.length; j++) {
        var script = entry.scripts[j];
        var acc = scripts[script.name] || (scripts[script.name] = { name: script.name, totalMs: 0, forcedMs: 0, calls: 0 });
        acc.totalMs += script.ms;
        acc.forcedMs += script.forcedMs;
        acc.calls++;
        if (script.invoker) {
          var iv = invocations[script.invoker] || (invocations[script.invoker] = { invoker: script.invoker, totalMs: 0, calls: 0 });
          iv.totalMs += script.ms;
          iv.calls++;
        }
      }
    }
    var topScripts = Object.keys(scripts)
      .map(function (name) {
        return scripts[name];
      })
      .sort(function (a, b) {
        return b.totalMs - a.totalMs;
      })
      .slice(0, 12);
    var topInvocations = Object.keys(invocations)
      .map(function (name) {
        return invocations[name];
      })
      .sort(function (a, b) {
        return b.totalMs - a.totalMs;
      })
      .slice(0, 10);
    return {
      frames: slice.length,
      totalMs: Math.round(total),
      maxMs: Math.round(max),
      blockingMs: Math.round(blocking),
      styleLayoutMs: Math.round(styleLayout),
      topScripts: topScripts,
      topInvocations: topInvocations,
      recent: slice.slice(-8).map(function (entry) {
        return {
          start: entry.start,
          duration: entry.duration,
          styleLayoutMs: entry.styleLayoutMs,
          scripts: entry.scripts.slice(0, 4)
        };
      })
    };
  }

  install('loaf', function () {
    if (typeof PerformanceObserver !== 'function') return;
    var supported = PerformanceObserver.supportedEntryTypes;
    if (supported && supported.indexOf('long-animation-frame') === -1) return;
    new PerformanceObserver(function (list) {
      var entries = list.getEntries();
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var scripts = [];
        var raw = entry.scripts || [];
        for (var j = 0; j < raw.length; j++) {
          var s = raw[j];
          if (!(s.duration > 0)) continue;
          var file = s.sourceURL ? s.sourceURL.replace(/^https?:\/\/[^/]+\//, '').split(/[\\/]/).pop() : '';
          scripts.push({
            name: (s.functionName || '(anonymous)') + (file ? ' @' + file : ''),
            file: s.sourceURL || '',
            pos: s.sourceCharPosition || 0,
            ms: Math.round(s.duration),
            forcedMs: Math.round(s.forcedStyleAndLayoutDuration || 0),
            invoker: s.invoker || ''
          });
        }
        var styleLayoutMs = entry.styleAndLayoutStart > 0 ? Math.max(0, entry.startTime + entry.duration - entry.styleAndLayoutStart) : 0;
        loafEntries.push({
          start: Math.round(entry.startTime),
          duration: Math.round(entry.duration),
          blocking: Math.round(entry.blockingDuration || 0),
          styleLayoutMs: Math.round(styleLayoutMs),
          scripts: scripts
        });
      }
      if (loafEntries.length > 500) loafEntries.splice(0, loafEntries.length - 500);
    }).observe({ type: 'long-animation-frame', buffered: false });
  });

  /* ------------------------------------------------------------------ *
   * 7. Cover-art downscale (opt-in)
   *
   * Spotify requests 640x640 art for 40-64px thumbnails. The size is
   * encoded in the image id prefix. A preloaded <img> avoids the blank
   * frame you would otherwise see while the smaller file decodes.
   * ------------------------------------------------------------------ */

  install('imgDownscale', function () {
    if (!cfg.imgDownscale) return;
    var queue = [];
    var scheduled = false;

    function schedule() {
      if (scheduled) return;
      scheduled = true;
      var run = function () {
        scheduled = false;
        var budget = 40;
        while (queue.length && budget-- > 0) processImage(queue.shift());
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
      else setTimeout(run, 400);
    }

    var SIZE_RANK = {
      ab67616d00004851: 1,
      ab67616d00001e02: 2,
      ab67616d0000b273: 3
    };

    function processImage(img) {
      if (!img || !img.isConnected || img.__xsoaImg) return;
      if (img.srcset || (img.getAttribute && img.getAttribute('srcset'))) return;
      var src = img.currentSrc || img.src;
      if (!src || src.indexOf('i.scdn.co/image/') === -1) return;
      var width = img.clientWidth || 0;
      var height = img.clientHeight || 0;
      var box = Math.max(width, height);
      if (box === 0 || box > 160) return;
      var physical = box * (window.devicePixelRatio || 1);
      var wanted = physical <= 64 ? 'ab67616d00004851' : 'ab67616d00001e02';
      var match = /^(.*\/image\/)(ab67616d[0-9a-f]{8})(.*)$/.exec(src);
      if (!match) return;
      var currentRank = SIZE_RANK[match[2]];
      var wantedRank = SIZE_RANK[wanted];
      if (!currentRank || !wantedRank || wantedRank >= currentRank) return;
      var next = match[1] + wanted + match[3];
      img.__xsoaImg = true;
      var preload = new Image();
      preload.onload = function () {
        if (img.isConnected) img.src = next;
        stats.imagesDownscaled++;
      };
      preload.src = next;
    }

    function track(img) {
      if (img && img.tagName === 'IMG') {
        queue.push(img);
        schedule();
      }
    }

    var srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (srcDescriptor && srcDescriptor.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: srcDescriptor.enumerable,
        get: srcDescriptor.get,
        set: function (value) {
          srcDescriptor.set.call(this, value);
          track(this);
        }
      });
    }

    var setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      setAttribute.call(this, name, value);
      if (name === 'src' && this.tagName === 'IMG') track(this);
    };
  });

  /* ------------------------------------------------------------------ *
   * 8. HUD
   *
   * Rendered inside a shadow root so its twice-a-second text updates do
   * not reach the page's MutationObservers (Spicetify, UBI, the lyrics
   * virtualizer all watch document.body).
   * ------------------------------------------------------------------ */

  var hud = null;

  install('hud', function () {
    var host = document.createElement('div');
    host.id = 'xsoa-hud';
    host.style.cssText =
      'position:fixed;right:12px;bottom:86px;z-index:2147483647;pointer-events:none;' +
      'opacity:.4;transition:opacity .25s ease;' +
      (cfg.hud ? '' : 'display:none;');
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '.pill{display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:999px;' +
      'background:rgba(12,12,12,.82);border:1px solid rgba(255,255,255,.09);' +
      'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
      'color:#b3b3b3;letter-spacing:.02em;box-shadow:0 2px 10px rgba(0,0,0,.35)}' +
      '.dot{width:6px;height:6px;border-radius:50%;background:#1ed760;flex:0 0 auto}' +
      '.v{color:#fff}' +
      '.u{opacity:.55;margin-left:-3px}' +
      '.sep{opacity:.25}' +
      'b{font-weight:700}' +
      '</style>' +
      '<div class="pill">' +
      '<span class="dot"></span>' +
      '<span class="v" data-fps>--</span><span class="u">fps</span>' +
      '<span class="sep">·</span>' +
      '<span class="v" data-jank>0</span><span class="u">jank</span>' +
      '<span class="sep">·</span>' +
      '<span class="v" data-max>0</span><span class="u">ms</span>' +
      '<span class="sep">·</span>' +
      '<span class="v" data-heap>0</span><span class="u">MB</span>' +
      '</div>';

    var dot = shadow.querySelector('.dot');
    var fpsEl = shadow.querySelector('[data-fps]');
    var jankEl = shadow.querySelector('[data-jank]');
    var maxEl = shadow.querySelector('[data-max]');
    var heapEl = shadow.querySelector('[data-heap]');

    var frames = 0;
    var fps = 0;
    var lastSecond = performance.now();
    var recent = [];
    var flashUntil = 0;
    var rafId = 0;
    var intervalId = 0;
    var loops = false;

    function frame(now) {
      rafId = 0;
      if (!loops || !cfg.hud || document.hidden) return;
      frames++;
      if (now - lastSecond >= 1000) {
        fps = Math.round((frames * 1000) / (now - lastSecond));
        frames = 0;
        lastSecond = now;
      }
      rafId = (nativeRaf || requestAnimationFrame)(frame);
    }

    var update = function () {
      if (!cfg.hud || document.hidden) return;
      var now = performance.now();
      while (recent.length && now - recent[0].at > 10000) recent.shift();
      var max = 0;
      for (var i = 0; i < recent.length; i++) if (recent[i].ms > max) max = recent[i].ms;
      var heap = 0;
      try {
        heap = Math.round((performance.memory && performance.memory.usedJSHeapSize) / 1048576) || 0;
      } catch (e) {}

      setText(fpsEl, String(fps));
      setText(jankEl, String(recent.length));
      setText(maxEl, String(Math.round(max)));
      setText(heapEl, String(heap));
      var color = fps >= 55 ? '#1ed760' : fps >= 40 ? '#ffa42b' : '#f15e6c';
      if (dot.style.background !== color) dot.style.background = color;
      var opacity = now < flashUntil ? '1' : '0.4';
      if (host.style.opacity !== opacity) host.style.opacity = opacity;
    };

    function setText(el, value) {
      if (el.textContent !== value) el.textContent = value;
    }

    addLongTaskSub(function (entries, now) {
      for (var i = 0; i < entries.length; i++) {
        recent.push({ at: now, ms: entries[i].duration });
        if (entries[i].duration >= 120) flashUntil = now + 1600;
      }
      while (recent.length && now - recent[0].at > 10000) recent.shift();
    });

    function startLoops() {
      if (loops || !cfg.hud || document.hidden) return;
      loops = true;
      frames = 0;
      lastSecond = performance.now();
      rafId = (nativeRaf || requestAnimationFrame)(frame);
      intervalId = setInterval(update, 500);
      update();
    }

    function stopLoops() {
      loops = false;
      if (rafId) {
        (nativeCancelRaf || cancelAnimationFrame)(rafId);
        rafId = 0;
      }
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = 0;
      }
    }

    function mount() {
      if (!document.body || host.isConnected) return;
      document.body.appendChild(host);
      startLoops();
    }

    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopLoops();
      else if (cfg.hud) startLoops();
    });

    window.addEventListener(
      'keydown',
      function (event) {
        if (event.ctrlKey && event.altKey && (event.key === 'h' || event.key === 'H')) {
          event.preventDefault();
          cfg.hud = !cfg.hud;
          host.style.display = cfg.hud ? '' : 'none';
          if (cfg.hud) startLoops();
          else stopLoops();
          save();
        }
      },
      true
    );

    hud = {
      show: function () {
        cfg.hud = true;
        host.style.display = '';
        startLoops();
        save();
      },
      hide: function () {
        cfg.hud = false;
        host.style.display = 'none';
        stopLoops();
        save();
      }
    };
  });

  /* ------------------------------------------------------------------ *
   * Public API
   * ------------------------------------------------------------------ */

  /* One WebGL context per page, reused so repeated `xsoa runtime` calls can
     never exhaust Chromium's context limit. */
  var gpuRenderer = null;
  function gpuName() {
    if (gpuRenderer !== null) return gpuRenderer;
    try {
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl');
      var ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      gpuRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
      if (gl && gl.getExtension('WEBGL_lose_context')) gl.getExtension('WEBGL_lose_context').loseContext();
    } catch (e) {
      gpuRenderer = 'unavailable';
    }
    return gpuRenderer;
  }

  window.__xsoaRuntime = true;
  window.__xsoa = {
    version: VERSION,
    cfg: cfg,
    stats: stats,
    active: active,
    failed: failed,
    set: function (name, value) {
      if (!(name in DEFAULTS)) return false;
      if (name === 'hud' && hud) {
        if (value) hud.show();
        else hud.hide();
        return true;
      }
      if (typeof DEFAULTS[name] === 'number') {
        if (name === 'spicyFps') cfg[name] = clampFps(value);
        else if (name === 'rafCap') cfg[name] = clampRafCap(value);
        else cfg[name] = Number(value);
      } else {
        cfg[name] = !!value;
      }
      save();
      return true;
    },
    spicyInfo: function () {
      var raw = readSpicyRaw();
      var effective = null;
      try {
        var source = cfg.spicyTune ? spicyTunedJson(raw, false) : raw;
        effective = source ? JSON.parse(source) : null;
      } catch (e) {}
      var globalCap = clampRafCap(cfg.rafCap);
      var limiterFps = effective && effective.animationFpsCapEnabled ? clampFps(effective.animationFpsCap) : null;
      /* Whichever limiter is tighter decides the paced frame rate. */
      var cap = limiterFps;
      if (globalCap > 0 && (cap === null || globalCap < cap)) cap = globalCap;
      return {
        tune: !!cfg.spicyTune,
        fps: clampFps(cfg.spicyFps),
        effectiveFps: cap,
        limiterFps: limiterFps,
        globalRafCap: globalCap,
        mergedReads: stats.spicySettingsMerged,
        raw: raw,
        effective: effective
      };
    },
    setSpicyFps: function (value) {
      cfg.spicyFps = clampFps(value);
      save();
      if (!cfg.spicyTune) return cfg.spicyFps;
      var raw = readSpicyRaw();
      try {
        var data = raw ? JSON.parse(raw) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
        data.animationFpsCapEnabled = true;
        data.animationFpsCap = cfg.spicyFps;
        localStorage.setItem(SPICY_SETTINGS_KEY, JSON.stringify(data));
      } catch (e) {}
      return cfg.spicyFps;
    },
    hud: function (on) {
      if (!hud) return false;
      if (on) hud.show();
      else hud.hide();
      return true;
    },
    loafCount: function () {
      return loafEntries.length;
    },
    loaf: function (fromIndex) {
      return loafReport(fromIndex);
    },
    blockedExtensions: function () {
      return blockedExt.slice();
    },
    blockExtension: function (pattern) {
      var p = String(pattern || '').trim();
      if (!p) return blockedExt.slice();
      var exists = blockedExt.some(function (x) {
        return x.toLowerCase() === p.toLowerCase();
      });
      if (!exists) {
        blockedExt.push(p);
        saveBlocked();
      }
      return blockedExt.slice();
    },
    unblockExtension: function (pattern) {
      var p = String(pattern || '').trim().toLowerCase();
      blockedExt = blockedExt.filter(function (x) {
        return x.toLowerCase() !== p;
      });
      saveBlocked();
      return blockedExt.slice();
    },
    report: function () {
      var heap = 0;
      try {
        heap = Math.round((performance.memory && performance.memory.usedJSHeapSize) / 1048576) || 0;
      } catch (e) {}
      return {
        version: VERSION,
        active: active.slice(),
        failed: failed.slice(),
        cfg: JSON.parse(JSON.stringify(cfg)),
        stats: {
          suppressedConsole: stats.suppressed,
          resizeEntriesCoalesced: stats.roCoalesced,
          scrollWritesSkipped: stats.scrollSkipped,
          imagesDownscaled: stats.imagesDownscaled,
          extensionsBlocked: stats.extensionsBlocked,
          blockedExtensions: blockedExt.slice(),
          blockedHits: stats.blockedHits,
          spicySettingsMerged: stats.spicySettingsMerged,
          rafCallbacksRun: stats.rafCallbacksRun,
          rafFramesDeferred: stats.rafFramesDeferred,
          longTasks: stats.longTasks,
          longTaskMaxMs: Math.round(stats.longTaskMax),
          longTaskTotalMs: Math.round(stats.longTaskTotal),
          uptimeSec: Math.round((Date.now() - stats.startedAt) / 1000)
        },
        heapMB: heap,
        nodes: document.getElementsByTagName('*').length,
        gpu: gpuName(),
        loaf: (function () {
          var summary = loafReport(0);
          return {
            frames: summary.frames,
            styleLayoutMs: summary.styleLayoutMs,
            blockingMs: summary.blockingMs,
            topScripts: summary.topScripts.slice(0, 8),
            topInvocations: summary.topInvocations.slice(0, 6)
          };
        })()
      };
    }
  };

  try {
    console.info(
      '[xSOA] runtime ' + VERSION + ' active: ' + active.join(', ') + (failed.length ? ' | failed: ' + failed.join('; ') : '')
    );
  } catch (e) {}
})();
