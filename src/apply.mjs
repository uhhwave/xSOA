// One-command pipeline: everything xSOA can do, each step independent and
// reversible with `xsoa restore`.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { detect } from './detect.mjs';
import { PATCHES, optimize, patchState } from './patches.mjs';
import { applySafeFlags, readFlags } from './flags.mjs';
import { setPrefs, isSpotifyRunning, prefsStatus } from './prefs.mjs';
import { setHighPerformance, gpuStatus } from './gpu.mjs';
import { truncateLogs, logPath } from './logs.mjs';
import { applyLaunchShortcuts, launchEntriesStatus } from './shortcut.mjs';
import { applyTrimmer, trimmerStatus } from './trimmer.mjs';

async function safely(name, fn) {
  try {
    const result = await fn();
    return { name, ok: result?.ok !== false, result };
  } catch (err) {
    return { name, ok: false, error: err?.message ?? String(err) };
  }
}

export async function applyAll({ experimental = false, all = false } = {}) {
  const info = await detect();
  const running = isSpotifyRunning();
  const steps = [];

  // 1. Runtime shim + file patches. These are read at next launch, so they are
  //    safe to write while Spotify is running.
  // Default = every non-experimental patch (the ones kept on purpose:
  // runtime shim, deferred Marketplace loader, UBI observer off).
  // `--experimental` opts into the quarantined patches as well.
  const pool = experimental ? PATCHES : PATCHES.filter((p) => p.risk !== 'experimental');
  const ids = pool.map((p) => p.id);
  steps.push(
    await safely('patches', async () => {
      const result = await optimize(info, ids);
      return { ok: true, applied: result.applied, failed: result.failed };
    }),
  );

  // 2. Launch flags (Spicetify config).
  steps.push(await safely('flags', applySafeFlags));

  // 3. Hardware acceleration in Spotify's prefs. Refused while Spotify is open
  //    because Spotify overwrites the file on exit.
  steps.push(
    await safely('hardware-acceleration', async () => {
      const result = await setPrefs({ 'ui.hardware_acceleration': 'true' });
      return result.ok ? { ok: true, changed: result.changed } : { ok: false, reason: result.reason };
    }),
  );

  // 4. Windows GPU preference (discrete adapter).
  steps.push(
    await safely('gpu-preference', async () => {
      const current = await gpuStatus();
      if (current.highPerformance) return { ok: true, already: true };
      return setHighPerformance(true);
    }),
  );

  // 5. Launch entry points: desktop/Start Menu shortcuts and the autostart
  //    Run key, so the flags above apply even when Spotify is started
  //    outside of Spicetify / xsoa launch.
  steps.push(
    await safely('launch-entries', async () => {
      const result = await applyLaunchShortcuts();
      return { ok: true, ...result };
    }),
  );

  // 6. Background RAM trimmer (native helper compiled locally, autostart).
  steps.push(
    await safely('memory-trimmer', async () => {
      const result = await applyTrimmer();
      return result.ok
        ? { ok: true, ...result }
        : { ok: true, skipped: result.reason ?? 'unavailable' };
    }),
  );

  // 7. Reclaim the debug log (only when Spotify is closed).
  steps.push(
    await safely('debug-log', async () => {
      if (running) return { ok: true, skipped: 'Spotify is running; log truncates on next apply' };
      const result = await truncateLogs();
      return result.ok ? result : { ok: false, reason: result.reason };
    }),
  );

  return { info, running, steps };
}

export function formatApply(result) {
  const lines = ['xSOA apply', ''];
  for (const step of result.steps) {
    if (step.error) {
      lines.push(`  FAIL  ${step.name}: ${step.error}`);
      continue;
    }
    const r = step.result ?? {};
    if (step.name === 'patches') {
      lines.push(`  ok    patches: ${r.applied.map((p) => p.id).join(', ') || '(none)'}`);
      for (const f of r.failed ?? []) lines.push(`        skipped ${f}`);
    } else if (step.name === 'flags') {
      lines.push(`  ok    flags: +${r.added.length} added${r.removed?.length ? `, -${r.removed.length} retired` : ''} (${r.total} total)`);
    } else if (step.name === 'hardware-acceleration') {
      lines.push(
        r.ok
          ? `  ok    hardware acceleration: ${r.changed?.length ? 'set to true' : 'already true'}`
          : `  skip  hardware acceleration: ${r.reason}`,
      );
    } else if (step.name === 'gpu-preference') {
      lines.push(
        step.ok
          ? `  ok    gpu preference: ${r.already ? 'already high-performance' : 'high-performance'}`
          : `  FAIL  gpu preference`,
      );
    } else if (step.name === 'launch-entries') {
      const parts = [];
      if (r.updated?.length) parts.push(`${r.updated.length} shortcut${r.updated.length === 1 ? '' : 's'} updated`);
      if (r.runUpdated) parts.push('autostart entry updated');
      lines.push(`  ok    launch entries: ${parts.length ? parts.join(', ') : `already set (${r.found ?? 0} shortcut${r.found === 1 ? '' : 's'} found)`}`);
    } else if (step.name === 'memory-trimmer') {
      if (r.skipped) lines.push(`  skip  memory trimmer: ${r.skipped}`);
      else
        lines.push(
          `  ok    memory trimmer: ${r.started ? 'started' : 'already running'} (pid ${r.pid}), autostart on — trims when minimized/tray${r.unfocused ? '/unfocused' : ''} after ${r.delaySec}s`,
        );
    } else if (step.name === 'debug-log') {
      lines.push(
        step.ok
          ? `  ok    debug log: ${r.skipped ?? `truncated, freed ${r.freedMB} MB`}`
          : `  skip  debug log: ${r.reason}`,
      );
    }
  }
  lines.push('');
  if (result.running) {
    lines.push('Spotify is running: updated files and flags take effect on the next reload or restart.');
  } else {
    lines.push('Done. Start Spotify normally — the HUD appears bottom-right (Ctrl+Alt+H toggles it).');
  }
  lines.push('Undo everything with:  xsoa restore');
  return lines.join('\n');
}

export async function status() {
  const info = await detect();
  const running = isSpotifyRunning();
  let indexHtml = '';
  try {
    indexHtml = await readFile(join(info.spotify.xpuiPath, 'index.html'), 'utf8');
  } catch {}
  const flags = await readFlags().catch(() => []);
  const gpu = await gpuStatus().catch(() => null);
  const prefs = await prefsStatus().catch(() => null);

  return {
    spotify: info.spotify.version,
    spicetify: info.spicetify.version,
    running,
    runtimeInjected: indexHtml.includes('xsoa-runtime.js'),
    patches: await patchState().catch(() => null),
    flags,
    accel: prefs?.hardwareAcceleration ?? 'unknown',
    gpuPreference: gpu?.value ?? 'not set',
    launchEntries: await launchEntriesStatus().catch(() => null),
    trimmer: await trimmerStatus().catch(() => null),
    logSizeMB: await (async () => {
      try {
        const { stat } = await import('node:fs/promises');
        const st = await stat(logPath());
        return +(st.size / 1048576).toFixed(1);
      } catch {
        return null;
      }
    })(),
  };
}

export function formatStatus(s) {
  const patchIds = s.patches?.patches?.map((p) => p.id) ?? [];
  const stale = patchIds.length > 0 && !s.runtimeInjected;
  const launch = s.launchEntries?.patched
    ? `${s.launchEntries.shortcuts.length} shortcut${s.launchEntries.shortcuts.length === 1 ? '' : 's'}${s.launchEntries.autostart ? ' + autostart' : ''}`
    : 'not modified';
  const lines = [
    `Spotify ${s.spotify ?? '?'}  (Spicetify ${s.spicetify ?? '?'})  ${s.running ? '[running]' : '[closed]'}`,
    `  xSOA runtime injected : ${s.runtimeInjected ? 'yes' : 'no'}`,
    `  patches               : ${patchIds.join(', ') || '(none)'}${stale ? '  [STALE — files were replaced; run `xsoa apply`]' : ''}`,
    `  launch flags          : ${s.flags.length ? s.flags.join(' ') : '(none)'}`,
    `  launch entries        : ${launch}`,
    `  memory trimmer        : ${s.trimmer?.running ? `running (pid ${s.trimmer.pid})` : s.trimmer?.built === false ? 'not built' : 'stopped'}${s.trimmer?.autostart ? ', autostart on' : ''}`,
    `  hardware acceleration : ${s.accel}`,
    `  GPU preference        : ${s.gpuPreference}`,
    `  chrome_debug.log      : ${s.logSizeMB === null ? 'missing' : s.logSizeMB + ' MB'}`,
  ];
  return lines.join('\n');
}
