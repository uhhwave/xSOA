// Background working-set trimmer for Spotify, implemented inside xSOA.
//
// `src/trimmer/main.rs` is compiled locally with rustc into a small static
// `bin/xsoa-trimmer.exe` (no runtime dependency, ~200 KB, raw Win32 FFI, no
// crates). It watches Spotify's windows and, after Spotify has been minimized,
// hidden in the tray or unfocused for a short delay, releases resident pages of
// Spotify's processes with EmptyWorkingSet whenever a process holds more than a
// small budget for its role. While Spotify is foreground nothing is touched,
// and no limits or code are left in Spotify's processes. Autostart is a
// per-user HKCU Run entry managed here; the helper is built as a GUI-subsystem
// binary so Windows can launch it directly without a script launcher or a
// console window.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, rm, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const BIN_DIR = join(ROOT, 'bin');
const EXE = join(BIN_DIR, 'xsoa-trimmer.exe');
const SOURCE = join(ROOT, 'src', 'trimmer', 'main.rs');
// Older builds hid the console through this generated VBS launcher. Kept
// only for migration/cleanup of existing installs.
const LEGACY_VBS = join(BIN_DIR, 'xsoa-trimmer-hidden.vbs');

const BACKUP_DIR = join(ROOT, '.xsoa-backup');
const BACKUP = join(BACKUP_DIR, 'trimmer.json');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'xSOA-Trimmer';
const OPTIONS_VERSION = 2;

function localAppData() {
  return process.env.LOCALAPPDATA || join(process.env.USERPROFILE, 'AppData', 'Local');
}

export function statePath() {
  return join(localAppData(), 'xSOA', 'trimmer-state.json');
}

/* ------------------------------------------------------------------ *
 * Build
 * ------------------------------------------------------------------ */

export async function ensureTrimmerBuilt({ force = false } = {}) {
  const sourceTime = await stat(SOURCE).then(
    (s) => s.mtimeMs,
    () => 0,
  );
  const exeTime = await stat(EXE).then(
    (s) => s.mtimeMs,
    () => 0,
  );
  if (!force && existsSync(EXE) && exeTime >= sourceTime) {
    return { ok: true, built: false, exe: EXE };
  }
  await mkdir(BIN_DIR, { recursive: true });
  const result = spawnSync(
    'rustc',
    [
      '-C',
      'opt-level=s',
      '-C',
      'panic=abort',
      '-C',
      'strip=symbols',
      '-o',
      EXE,
      SOURCE,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.error) {
    if (existsSync(EXE)) return { ok: true, built: false, exe: EXE };
    return { ok: false, reason: `rustc not available (${result.error.message})` };
  }
  if (result.status !== 0 || !existsSync(EXE)) {
    return {
      ok: false,
      reason: `compile failed: ${(result.stderr || result.stdout || 'unknown error').trim()}`,
    };
  }
  // MSVC link emits a .pdb next to the exe even when symbols are stripped.
  for (const pdb of ['xsoa-trimmer.pdb', 'xsoa-trimmer-rs.pdb']) {
    await rm(join(BIN_DIR, pdb), { force: true });
  }
  return { ok: true, built: true, exe: EXE };
}

/* ------------------------------------------------------------------ *
 * State / running process
 * ------------------------------------------------------------------ */

export async function readTrimmerState() {
  try {
    return JSON.parse(await readFile(statePath(), 'utf8'));
  } catch {
    return null;
  }
}

async function processAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return /xsoa-trimmer\.exe/i.test(out);
  } catch {
    return false;
  }
}

export async function runningDaemonPid() {
  const state = await readTrimmerState();
  if (state?.daemonPid && (await processAlive(state.daemonPid))) return state.daemonPid;
  // The state file is heartbeat-updated; if it is missing, fall back to a
  // process-name lookup so a stray daemon can still be stopped.
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-Process xsoa-trimmer -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id",
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
    const pid = Number(out);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Autostart (direct HKCU Run entry, no script launcher)
 * ------------------------------------------------------------------ */

function regQuery(name) {
  try {
    const out = execFileSync('reg', ['query', RUN_KEY, '/v', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const match = /REG_SZ\s+([^\r\n]*)/.exec(out);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function regSet(name, data) {
  execFileSync('reg', ['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', data, '/f'], {
    stdio: 'ignore',
    windowsHide: true,
  });
}

function regDelete(name) {
  try {
    execFileSync('reg', ['delete', RUN_KEY, '/v', name, '/f'], { stdio: 'ignore', windowsHide: true });
  } catch {
    // already gone
  }
}

function runCommand(unfocused, delaySec) {
  return `"${EXE}" --daemon --delay=${delaySec}${unfocused ? ' --unfocused' : ''} --state="${statePath()}"`;
}

function isOurRunValue(value) {
  if (!value) return false;
  const low = value.toLowerCase();
  return low.includes(EXE.toLowerCase()) || low.includes('xsoa-trimmer-hidden.vbs');
}

async function readBackup() {
  try {
    return JSON.parse(await readFile(BACKUP, 'utf8'));
  } catch {
    return null;
  }
}

async function registerAutostart(unfocused, delaySec) {
  await mkdir(BACKUP_DIR, { recursive: true });
  let backup = await readBackup();
  if (!backup) {
    backup = {
      name: RUN_NAME,
      key: RUN_KEY,
      previous: regQuery(RUN_NAME),
      options: { v: OPTIONS_VERSION, unfocused, delaySec },
    };
  } else {
    backup.options = { v: OPTIONS_VERSION, unfocused, delaySec };
  }
  await rm(LEGACY_VBS, { force: true });
  regSet(RUN_NAME, runCommand(unfocused, delaySec));
  await writeFile(BACKUP, JSON.stringify(backup, null, 2));
  return backup;
}

async function cleanupLegacyLauncher() {
  await rm(LEGACY_VBS, { force: true });
}

/* ------------------------------------------------------------------ *
 * Daemon control
 * ------------------------------------------------------------------ */

export async function stopTrimmer() {
  const pid = await runningDaemonPid();
  if (!pid) return { stopped: false, reason: 'not running' };
  try {
    process.kill(pid);
  } catch {
    // may already be exiting
  }
  for (let i = 0; i < 10; i++) {
    if (!(await processAlive(pid))) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  if (await processAlive(pid)) {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
  return { stopped: true, pid };
}

export async function startTrimmer({ unfocused = true, delaySec = 20 } = {}) {
  const build = await ensureTrimmerBuilt();
  if (!build.ok) return { ok: false, reason: build.reason };

  const current = await runningDaemonPid();
  if (current) {
    const state = await readTrimmerState();
    // A freshly rebuilt exe only takes effect after a restart.
    if (!build.built && state && !!state.unfocused === !!unfocused && state.delaySec === delaySec) {
      return { ok: true, started: false, pid: current, unfocused, delaySec };
    }
    await stopTrimmer();
  }

  const args = ['--daemon', `--delay=${delaySec}`, ...(unfocused ? ['--unfocused'] : []), `--state=${statePath()}`];
  const child = spawn(EXE, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  await new Promise((r) => setTimeout(r, 600));
  const pid = await runningDaemonPid();
  return { ok: Boolean(pid), started: true, pid, unfocused, delaySec };
}

/**
 * Enable the trimmer + autostart. Keeps the previously chosen options when
 * none are passed.
 */
export async function enableTrimmer({ unfocused, delaySec } = {}) {
  const existing = await readBackup();
  const previousOptions = existing?.options;
  /* Pre-v2 backups defaulted to minimized/tray only; migrate them to the
     unfocused default unless the user passed an explicit option. */
  const keptOptions = previousOptions && Number(previousOptions.v) >= OPTIONS_VERSION ? previousOptions : null;
  const finalUnfocused = unfocused === undefined ? (keptOptions ? Boolean(keptOptions.unfocused) : true) : Boolean(unfocused);
  const finalDelay =
    delaySec === undefined
      ? Number.isFinite(previousOptions?.delaySec)
        ? previousOptions.delaySec
        : 20
      : Math.max(0, Math.round(delaySec));

  const started = await startTrimmer({ unfocused: finalUnfocused, delaySec: finalDelay });
  if (!started.ok) return started;
  await registerAutostart(finalUnfocused, finalDelay);
  return { ...started, autostart: true, unfocused: finalUnfocused, delaySec: finalDelay };
}

export async function disableTrimmer() {
  const stopped = await stopTrimmer();
  let backup = await readBackup();
  if (!backup) backup = { name: RUN_NAME, key: RUN_KEY, previous: null, options: null };
  if (backup.previous === null || backup.previous === undefined) regDelete(RUN_NAME);
  else regSet(RUN_NAME, backup.previous);
  await rm(BACKUP, { force: true });
  await cleanupLegacyLauncher();
  return { ok: true, ...stopped, autostartRemoved: true };
}

export async function trimmerStatus() {
  const build = await ensureTrimmerBuilt();
  const pid = await runningDaemonPid();
  const state = await readTrimmerState();
  const backup = await readBackup();
  const runValue = regQuery(RUN_NAME);
  return {
    built: build.ok,
    buildError: build.reason ?? null,
    running: Boolean(pid),
    pid,
    autostart: isOurRunValue(runValue),
    runValue,
    options: backup?.options ?? null,
    state,
  };
}

/* ------------------------------------------------------------------ *
 * One-shot trim (`xsoa trim`)
 * ------------------------------------------------------------------ */

export async function trimNow({ force = true } = {}) {
  const build = await ensureTrimmerBuilt();
  if (!build.ok) return { ok: false, reason: build.reason };
  const result = spawnSync(EXE, ['--once', ...(force ? ['--force'] : []), `--state=${statePath()}`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const text = (result.stdout || '').trim().split(/\r?\n/).pop() || '';
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, reason: (result.stderr || text || 'no output from trimmer').trim() };
  }
}

/* ------------------------------------------------------------------ *
 * apply / restore integration
 * ------------------------------------------------------------------ */

export async function applyTrimmer() {
  return enableTrimmer({});
}

export async function restoreTrimmer() {
  let backup = await readBackup();
  const stopped = await stopTrimmer();
  if (backup) {
    if (backup.previous === null || backup.previous === undefined) regDelete(RUN_NAME);
    else regSet(RUN_NAME, backup.previous);
    await rm(BACKUP, { force: true });
    await cleanupLegacyLauncher();
    return { restored: true, stopped: stopped.stopped, autostartRestored: true };
  }
  // No backup, but remove a leftover registration of ours if present.
  const runValue = regQuery(RUN_NAME);
  if (isOurRunValue(runValue)) {
    regDelete(RUN_NAME);
    await cleanupLegacyLauncher();
    return { restored: true, stopped: stopped.stopped, autostartRestored: true };
  }
  await cleanupLegacyLauncher();
  return { restored: false, reason: 'no trimmer backup', stopped: stopped.stopped };
}

export function formatTrimmer(status) {
  const lines = [];
  if (!status.built) {
    lines.push(`xSOA trimmer: not built (${status.buildError ?? 'unknown error'})`);
    return lines.join('\n');
  }
  lines.push(`xSOA trimmer: ${status.running ? `running (pid ${status.pid})` : 'stopped'} | autostart: ${status.autostart ? 'on' : 'off'}`);
  const opts = status.options;
  if (opts) lines.push(`  policy: minimized / tray${opts.unfocused ? ' / unfocused' : ''}, delay ${opts.delaySec ?? 20}s`);
  const st = status.state;
  if (st) {
    let lastPass = '';
    if (st.lastPassAtMs > 0 && Number.isFinite(Number(st.updatedAtMs))) {
      const ago = Math.max(0, Math.round((Date.now() - st.lastPassAtMs) / 1000));
      lastPass = ` | last pass ${ago}s ago`;
    }
    lines.push(
      `  background now: ${st.background ? 'yes' : 'no'} | passes ${st.passes ?? 0} | trims ${st.trims ?? 0} | freed ${st.freedMB ?? 0} MB total (last ${st.lastFreedMB ?? 0} MB)${lastPass}`,
    );
    const procs = (st.processes ?? []).filter((p) => p.wsBeforeMB >= 0);
    if (procs.length) {
      lines.push('  processes:');
      for (const p of st.processes) {
        lines.push(
          `    pid ${String(p.pid).padEnd(7)} ${String(p.type).padEnd(8)} ${String(p.wsBeforeMB).padStart(7)} MB -> ${String(p.wsAfterMB).padStart(6)} MB (cap ${p.capMB} MB)${p.trimmed ? '  trimmed' : ''}`,
        );
      }
    }
  }
  return lines.join('\n');
}
