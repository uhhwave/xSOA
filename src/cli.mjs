#!/usr/bin/env node
import { detect, formatDetect } from './detect.mjs';
import { doctor, formatDoctor } from './doctor.mjs';
import { runBench, formatBench } from './bench.mjs';
import { launch, stop } from './launch.mjs';
import { PATCHES, optimize, restoreTo, formatOptimize } from './patches.mjs';
import { applySafeFlags, restoreFlags } from './flags.mjs';
import { profileScenario, formatProfile } from './profile.mjs';
import { inspect, formatInspection } from './inspect.mjs';
import { sliceAt, formatSlice } from './slice.mjs';
import { startMonitor, formatMonitor } from './monitor.mjs';
import { applyAll, formatApply, status, formatStatus } from './apply.mjs';
import { setPrefs, restorePrefs } from './prefs.mjs';
import { setHighPerformance, gpuStatus, restoreGpu } from './gpu.mjs';
import { reportLogs, formatLogReport, truncateLogs } from './logs.mjs';
import { createShortcut, removeShortcut, restoreLaunchShortcuts } from './shortcut.mjs';
import { trimNow, enableTrimmer, disableTrimmer, trimmerStatus, formatTrimmer, restoreTrimmer } from './trimmer.mjs';
import { CDP } from './cdp.mjs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const [command = 'help', ...args] = process.argv.slice(2);

function arg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx === -1 ? fallback : args[idx + 1] ?? fallback;
}

async function live(expression) {
  const cdp = await CDP.connect(Number(arg('port', 8088)));
  try {
    return await cdp.evaluate(expression, true);
  } finally {
    cdp.close();
  }
}

async function main() {
  switch (command) {
    case 'detect': {
      const info = await detect();
      if (args.includes('--json')) console.log(JSON.stringify(info, null, 2));
      else console.log(formatDetect(info));
      return;
    }
    case 'doctor': {
      const info = await detect();
      const report = await doctor(info);
      if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
      else console.log(formatDoctor(report));
      return;
    }
    case 'apply': {
      const result = await applyAll({
        all: args.includes('--all'),
        experimental: args.includes('--experimental'),
      });
      console.log(formatApply(result));
      return;
    }
    case 'status': {
      const s = await status();
      if (args.includes('--json')) console.log(JSON.stringify(s, null, 2));
      else console.log(formatStatus(s));
      return;
    }
    case 'launch': {
      const result = await launch({
        port: Number(arg('port', 8088)),
        isolated: args.includes('--isolated'),
      });
      console.log(`Launched Spotify (pid ${result.pid}) with CDP on ${arg('port', 8088)}`);
      console.log('Flags: ' + result.flags.join(' '));
      return;
    }
    case 'stop': {
      console.log(JSON.stringify(await stop()));
      return;
    }
    case 'optimize': {
      const info = await detect();
      const requested = arg('patches', '').split(',').filter(Boolean);
      const pool = args.includes('--experimental') ? PATCHES : PATCHES.filter((p) => p.risk !== 'experimental');
      const ids = requested.length
        ? requested
        : args.includes('--all')
          ? pool.map((p) => p.id)
          : pool.filter((p) => p.enabledByDefault).map((p) => p.id);
      const result = args.includes('--flags-only') ? { applied: [], failed: [] } : await optimize(info, ids);
      console.log(formatOptimize(result));
      if (args.includes('--flags') || args.includes('--flags-only')) {
        const flags = await applySafeFlags();
        console.log(`  flags added: ${flags.added.join(', ') || '(none)'}`);
      }
      return;
    }
    case 'restore': {
      const info = await detect();
      console.log(JSON.stringify(await restoreFlags()));
      console.log(JSON.stringify(await restorePrefs()));
      console.log(JSON.stringify(await restoreGpu()));
      console.log(JSON.stringify(await removeShortcut()));
      console.log(JSON.stringify(await restoreLaunchShortcuts()));
      console.log(JSON.stringify(await restoreTrimmer()));
      console.log(JSON.stringify(await restoreTo(info.spotify.xpuiPath)));
      return;
    }
    case 'prefs': {
      const [key, value] = args.filter((a) => !a.startsWith('--'));
      if (!key || !value) {
        console.log('Usage: xsoa prefs ui.hardware_acceleration true');
        return;
      }
      console.log(JSON.stringify(await setPrefs({ [key]: value }), null, 2));
      return;
    }
    case 'gpu': {
      const mode = args.find((a) => a === 'on' || a === 'off');
      if (mode) console.log(JSON.stringify(await setHighPerformance(mode === 'on'), null, 2));
      else console.log(JSON.stringify(await gpuStatus(), null, 2));
      return;
    }
    case 'logs': {
      if (args.includes('--truncate')) {
        console.log(JSON.stringify(await truncateLogs(), null, 2));
        return;
      }
      const report = await reportLogs({ top: Number(arg('top', 12)) });
      if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
      else console.log(formatLogReport(report));
      return;
    }
    case 'shortcut': {
      console.log(JSON.stringify(await createShortcut(['--remote-debugging-port=8088']), null, 2));
      return;
    }
    case 'trim': {
      const result = await trimNow({ force: !args.includes('--budget') });
      if (!result.ok) {
        console.log('trim failed: ' + result.reason);
        return;
      }
      console.log(`Trimmed ${result.trims} process${result.trims === 1 ? '' : 'es'}, freed ${result.freedMB} MB of Spotify working set.`);
      for (const p of result.processes ?? []) {
        console.log(
          `  pid ${String(p.pid).padEnd(7)} ${String(p.type).padEnd(8)} ${String(p.wsBeforeMB).padStart(7)} MB -> ${String(p.wsAfterMB).padStart(6)} MB${p.trimmed ? '  trimmed' : ''}`,
        );
      }
      return;
    }
    case 'trimmer': {
      const sub = args.find((a) => a === 'on' || a === 'off' || a === 'status') ?? 'status';
      if (sub === 'on') {
        const unfocused = args.includes('--unfocused') ? true : args.includes('--no-unfocused') ? false : undefined;
        const delayArg =
          args.find((a) => /^--delay=/.test(a)) ??
          (args.indexOf('--delay') !== -1 ? `--delay=${args[args.indexOf('--delay') + 1]}` : null);
        const parsedDelay = delayArg ? Number(delayArg.split('=')[1]) : undefined;
        const result = await enableTrimmer({
          unfocused,
          delaySec: Number.isFinite(parsedDelay) ? parsedDelay : undefined,
        });
        if (!result.ok) {
          console.log('trimmer on failed: ' + result.reason);
          return;
        }
        console.log(
          `xSOA trimmer: ${result.started ? 'started' : 'already running'} (pid ${result.pid}) | autostart on | policy: minimized/tray${result.unfocused ? '/unfocused' : ''}, delay ${result.delaySec}s`,
        );
        return;
      }
      if (sub === 'off') {
        console.log(JSON.stringify(await disableTrimmer(), null, 2));
        return;
      }
      console.log(formatTrimmer(await trimmerStatus()));
      return;
    }
    case 'mods': {
      const sub = args.find((a) => a === 'block' || a === 'unblock' || a === 'filter' || a === 'list') ?? 'list';
      try {
        if (sub === 'filter') {
          const mode = args.find((a) => a === 'on' || a === 'off');
          if (!mode) {
            console.log('Usage: xsoa mods filter on|off');
            return;
          }
          const raw = await live(`JSON.stringify(window.__xsoa ? (window.__xsoa.set('extensionFilter', ${mode === 'on'}), window.__xsoa.cfg.extensionFilter) : null)`);
          if (!raw) {
            console.log('xSOA runtime is not active in the running Spotify.');
            return;
          }
          console.log(`Extension filter ${JSON.parse(raw) ? 'on' : 'off'}. Reload Spotify to apply to already-loaded extensions.`);
          return;
        }
        if (sub === 'block' || sub === 'unblock') {
          const pattern = args.find((a) => !a.startsWith('--') && a !== sub);
          if (!pattern) {
            console.log(`Usage: xsoa mods ${sub} <name-or-url-part>`);
            return;
          }
          const fn = sub === 'block' ? 'blockExtension' : 'unblockExtension';
          const raw = await live(
            `JSON.stringify(window.__xsoa ? window.__xsoa.${fn}(${JSON.stringify(pattern)}) : null)`,
          );
          const list = raw ? JSON.parse(raw) : null;
          if (!list) {
            console.log('xSOA runtime is not active in the running Spotify.');
            return;
          }
          console.log(`Blocked extensions: ${list.length ? list.join(', ') : '(none)'}`);
          console.log('Reload Spotify to apply.');
          return;
        }
        const raw = await live(
          `JSON.stringify(window.__xsoa ? {
            extensions: (window.Spicetify && Spicetify.Config && Spicetify.Config.extensions) || [],
            blocked: window.__xsoa.blockedExtensions(),
            hits: window.__xsoa.stats.blockedHits || {},
            filter: window.__xsoa.cfg.extensionFilter
          } : null)`,
        );
        const data = raw ? JSON.parse(raw) : null;
        if (!data) {
          console.log('xSOA runtime is not active in the running Spotify (reload it after `xsoa apply`).');
          return;
        }
        const isBlocked = (name) => {
          const low = String(name).toLowerCase();
          return data.blocked.find((p) => low.includes(String(p).toLowerCase())) ?? null;
        };
        console.log(`Extension filter: ${data.filter ? 'on' : 'off'} (opt-in) | blocked patterns: ${data.blocked.length ? data.blocked.join(', ') : '(none)'}`);
        if (!data.extensions.length) console.log('  (no extensions reported yet — Marketplace loads after the page is idle)');
        for (const ext of data.extensions) {
          const hit = isBlocked(ext);
          console.log(`  ${hit ? 'skip' : 'load'}  ${ext}${hit ? `  [matches "${hit}"]` : ''}`);
        }
        const hits = Object.entries(data.hits ?? {}).filter(([, n]) => n > 0);
        if (hits.length) console.log(`  blocked this session: ${hits.map(([k, n]) => `${k} x${n}`).join(', ')}`);
      } catch (err) {
        console.log(`Spotify is not reachable over CDP (${err?.message ?? err}). Start it normally or with xsoa launch.`);
      }
      return;
    }
    case 'spicy': {
      const sub = args.find((a) => !a.startsWith('--')) ?? 'status';
      try {
        if (sub === 'on' || sub === 'off') {
          const raw = await live(`JSON.stringify(window.__xsoa ? (window.__xsoa.set('spicyTune', ${sub === 'on'}), window.__xsoa.cfg.spicyTune) : null)`);
          if (raw === null) {
            console.log('xSOA runtime is not active in the running Spotify.');
            return;
          }
          console.log(`Spicy Lyrics tuning ${JSON.parse(raw) ? 'on' : 'off'}. Reload Spotify to apply to the loaded extension.`);
          return;
        }
        if (sub === 'fps') {
          const n = Number(args.find((a) => /^\d+$/.test(a)));
          if (!Number.isFinite(n) || n < 15 || n > 240) {
            console.log('Usage: xsoa spicy fps <15-240>');
            return;
          }
          const raw = await live(`JSON.stringify(window.__xsoa ? (function () {
            var x = window.__xsoa;
            x.set('spicyTune', true);
            var fps = x.setSpicyFps(${n});
            return { fps: fps, info: x.spicyInfo() };
          })() : null)`);
          if (raw === null) {
            console.log('xSOA runtime is not active in the running Spotify.');
            return;
          }
          const data = JSON.parse(raw);
          const effective = data.info?.effectiveFps;
          console.log(
            `Spicy Lyrics tuning on, frame cap set to ${data.fps} fps${effective != null && effective !== data.fps ? ` (effective ${effective} fps)` : ''}. Reload Spotify to apply.`,
          );
          return;
        }
        if (sub !== 'status') {
          console.log('Usage: xsoa spicy [on|off|fps <15-240>]');
          return;
        }
        const raw = await live(`JSON.stringify(window.__xsoa ? {
          info: window.__xsoa.spicyInfo(),
          loaded: performance.getEntriesByType('resource').some(r => /spicy-lyrics|spicylyrics/i.test(r.name)) ||
            [...document.scripts].some(s => /spicy-lyrics/i.test(s.src || '')),
          installed: !!window.Spicetify && (
            (Array.isArray(Spicetify.Config?.extensions) && Spicetify.Config.extensions.includes('spicy-lyrics.mjs')) ||
            [...document.scripts].some(s => /spicy-lyrics/i.test(s.src || ''))
          )
        } : null)`);
        const data = raw ? JSON.parse(raw) : null;
        if (!data) {
          console.log('xSOA runtime is not active in the running Spotify (reload it after `xsoa apply`).');
          return;
        }
        const info = data.info;
        const capped = info.effectiveFps;
        const viaGlobal =
          info.globalRafCap > 0 && (info.limiterFps == null || info.globalRafCap < info.limiterFps);
        const viaSpicy =
          info.limiterFps != null && (!info.globalRafCap || info.limiterFps <= info.globalRafCap);
        const capText =
          capped == null
            ? 'off'
            : `${capped} fps${viaGlobal ? ' via xSOA global rAF cap' : viaSpicy ? ' via Spicy limiter' : ''}`;
        console.log(
          `Spicy Lyrics tuning: ${info.tune ? 'on' : 'off'} | frame cap ${capText} | developer mode ${info.tune ? 'forced off' : 'left to Spicy'}`,
        );
        if (info.smartPacing) console.log(`  smart pacing: ${info.globalRafCap} fps right now (base ${info.baseRafCap} fps)`);
        console.log(`  installed: ${data.installed ? 'yes' : 'not seen yet'} | loaded this session: ${data.loaded ? 'yes' : 'no'}`);
        console.log(`  effective settings: ${info.effective ? JSON.stringify(info.effective) : '(none)'}`);
        console.log(`  stored SL:settings: ${info.raw ?? '(unset)'}`);
        console.log(`  tuned reads: ${info.mergedReads} this session`);
        if (!data.loaded) {
          console.log('  (Spicy loads from jsDelivr via Marketplace after startup; `xsoa spicy fps 30` makes it even lighter)');
        }
      } catch (err) {
        console.log(`Spotify is not reachable over CDP (${err?.message ?? err}). Start it normally or with xsoa launch.`);
      }
      return;
    }
    case 'runtime': {
      const sub = args.find((a) => a === 'raf' || a === 'set');
      if (sub === 'raf') {
        const n = Number(args[args.indexOf('raf') + 1]);
        if (!Number.isFinite(n) || n < 0 || n > 240 || (n > 0 && n < 15)) {
          console.log('Usage: xsoa runtime raf <0|15-240>');
          return;
        }
        const raw = await live(
          `JSON.stringify(window.__xsoa ? (window.__xsoa.set('rafCap', ${Math.round(n)}), window.__xsoa.cfg.rafCap) : null)`,
        );
        const val = raw === null ? null : JSON.parse(raw);
        if (val === null) {
          console.log('xSOA runtime is not active in the running Spotify.');
          return;
        }
        console.log(
          val > 0
            ? `Global rAF cap set to ${val} fps. Reload Spotify so Spicy and mods pick up the change cleanly.`
            : 'Global rAF cap off (page runs at display refresh). Reload Spotify to apply cleanly.',
        );
        return;
      }
      if (sub === 'set') {
        const idx = args.indexOf('set');
        const key = args[idx + 1];
        const rawVal = args[idx + 2];
        if (!key || rawVal === undefined) {
          console.log('Usage: xsoa runtime set <key> <value>');
          return;
        }
        let value;
        if (/^(true|on)$/i.test(rawVal)) value = true;
        else if (/^(false|off)$/i.test(rawVal)) value = false;
        else if (rawVal !== '' && Number.isFinite(Number(rawVal))) value = Number(rawVal);
        else value = rawVal;
        const raw = await live(
          `JSON.stringify(window.__xsoa ? (function () {
            var ok = window.__xsoa.set(${JSON.stringify(key)}, ${JSON.stringify(value)});
            return { ok: ok, value: ok ? window.__xsoa.cfg[${JSON.stringify(key)}] : null };
          })() : null)`,
        );
        const res = raw ? JSON.parse(raw) : null;
        if (!res) {
          console.log('xSOA runtime is not active in the running Spotify.');
          return;
        }
        if (!res.ok) {
          console.log(`Unknown runtime setting: ${key}`);
          return;
        }
        console.log(`xSOA ${key} = ${JSON.stringify(res.value)}. Some features apply on next Spotify reload.`);
        return;
      }
      const raw = await live('JSON.stringify(window.__xsoa ? window.__xsoa.report() : null)');
      const report = raw ? JSON.parse(raw) : null;
      if (!report) {
        console.log('xSOA runtime is not active in the running Spotify (restart it after `xsoa apply`).');
        return;
      }
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    case 'loaf': {
      const from = Number(arg('from', 0)) || 0;
      const raw = await live(`JSON.stringify(window.__xsoa && window.__xsoa.loaf ? window.__xsoa.loaf(${from}) : null)`);
      const data = raw ? JSON.parse(raw) : null;
      if (!data) {
        console.log('xSOA runtime is not active in the running Spotify (reload it after `xsoa apply`).');
        return;
      }
      if (args.includes('--json')) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      console.log(
        `Long animation frames: ${data.frames} | total ${data.totalMs}ms max ${data.maxMs}ms | blocking ${data.blockingMs}ms | style/layout ${data.styleLayoutMs}ms`,
      );
      if (data.topInvocations?.length) {
        console.log('\nTop invokers:');
        for (const i of data.topInvocations) console.log(`  ${String(i.totalMs).padStart(6)} ms (${i.calls}x)  ${i.invoker}`);
      }
      if (data.topScripts?.length) {
        console.log('\nTop scripts:');
        for (const s of data.topScripts) console.log(`  ${String(s.totalMs).padStart(6)} ms (${String(s.forcedMs).padStart(5)} forced, ${s.calls}x)  ${s.name}`);
      }
      return;
    }
    case 'hud': {
      const mode = args.find((a) => a === 'on' || a === 'off' || a === 'toggle');
      if (!mode) {
        console.log(JSON.stringify(JSON.parse((await live('JSON.stringify(window.__xsoa ? window.__xsoa.cfg : null)')) || 'null'), null, 2));
        return;
      }
      if (mode === 'toggle') await live('window.__xsoa && window.__xsoa.hud(!window.__xsoa.cfg.hud)');
      else await live(`window.__xsoa && window.__xsoa.hud(${mode === 'on'})`);
      console.log(`HUD ${mode === 'toggle' ? 'toggled' : mode + 'ed'} in the running Spotify.`);
      return;
    }
    case 'profile': {
      const payload = await profileScenario({
        port: Number(arg('port', 8088)),
        scenario: arg('scenario', 'nav'),
        outDir: 'benchmarks',
      });
      console.log(formatProfile(payload));
      return;
    }
    case 'inspect': {
      const [file, pattern] = args.filter((a) => !a.startsWith('--'));
      if (!file || !pattern) throw new Error('Usage: xsoa inspect <file> <regex> [--limit N]');
      const result = await inspect(file, pattern, Number(arg('limit', 6)));
      console.log(formatInspection(result));
      return;
    }
    case 'slice': {
      const file = arg('file', 'xpui-modules.js');
      const [line, column] = args.filter((a) => /^\d+:\d+$/.test(a))[0]?.split(':').map(Number) ?? [15, 1];
      console.log(formatSlice(await sliceAt(file, line, column, Number(arg('radius', 1400)))));
      return;
    }
    case 'monitor': {
      const payload = await startMonitor({ port: Number(arg('port', 8088)) });
      console.log(formatMonitor(payload));
      return;
    }
    case 'monitor-stop': {
      const dir = join(process.cwd(), 'benchmarks');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '.monitor-stop'), String(Date.now()));
      console.log('Stop signal sent; the monitor will write its report shortly.');
      return;
    }
    case 'bench': {
      const payload = await runBench({
        port: Number(arg('port', 8088)),
        runs: Number(arg('runs', 5)),
        scenarios: arg('scenarios', 'nav,search,playlist').split(','),
        label: arg('label', 'baseline'),
        outDir: 'benchmarks',
      });
      console.log(formatBench(payload));
      return;
    }
    default:
      console.log(`xSOA — performance layer for the Spotify desktop app

Usage:
  xsoa apply            Apply everything: runtime shim, flags, prefs, GPU, log cleanup
  xsoa restore          Undo everything xSOA changed (one command)
  xsoa status           Show what is currently applied

  xsoa detect           Spotify/Spicetify paths, versions, mods
  xsoa doctor           Scan bundle + mods for expensive patterns
  xsoa logs [--top N]   chrome_debug.log size + top console spam
  xsoa logs --truncate  Reclaim the log file
  xsoa gpu [on|off]     Windows high-performance GPU preference for Spotify.exe
  xsoa prefs <k> <v>    Edit a Spotify pref (close Spotify first)
  xsoa shortcut         Create a "Spotify (xSOA)" desktop shortcut with all flags
  xsoa trim             Trim Spotify's working set once, right now
  xsoa trimmer on|off   Background RAM trimmer while Spotify is hidden or unfocused (autostart)
  xsoa trimmer status   Trimmer state, options, last pass and freed MB

  xsoa launch [--isolated] [--port N]   Start Spotify with CDP attached
  xsoa stop                             Stop the instance started by xsoa
  xsoa mods             List Marketplace extensions (+ optional block list)
  xsoa mods block <x>   Optional: block a Marketplace extension before it loads (reload to apply)
  xsoa mods unblock <x> Allow a blocked extension again (reload to apply)
  xsoa mods filter on|off  Enable/disable the optional extension filter
  xsoa spicy            Spicy Lyrics tuning status (frame cap + dev mode off)
  xsoa spicy on|off     Toggle Spicy Lyrics tuning (reload to apply)
  xsoa spicy fps <n>    Frame cap for Spicy Lyrics, 15-240 (default 60; reload to apply)
  xsoa runtime                          Live runtime stats from the running Spotify (incl. raf state + p95)
  xsoa runtime raf <0|15-240>           Cap page JS animation frames (default 60; 0 = off)
  xsoa runtime set <key> <value>        Change a runtime feature (e.g. rafCapBattery 0, preconnect off)
  xsoa loaf [--json] [--from N]         Long-frame attribution (scripts/invokers/style+layout)
  xsoa hud [on|off]                     Toggle the in-app performance pill
  xsoa monitor / monitor-stop           Long-running live profiler
  xsoa bench / profile                  Scripted timing runs (only after a change)
  xsoa optimize [--all] [--experimental] Apply only the bundle patches
`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
