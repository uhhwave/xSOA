// Windows per-application GPU preference (Settings > Display > Graphics).
// Backed by HKCU\Software\Microsoft\DirectX\UserGpuPreferences, value name =
// full exe path, data "GpuPreference=2;" for High performance.
// This is the same thing the user could set by hand in Windows Settings, but
// reversible from here and applied to the exact Spotify executable.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { detect } from './detect.mjs';
import { isSpotifyRunning } from './prefs.mjs';

const KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences';
const BACKUP_DIR = join(process.cwd(), '.xsoa-backup');
const BACKUP = join(BACKUP_DIR, 'gpu.json');
const HIGH_PERFORMANCE = 'GpuPreference=2;';

function regQuery(name) {
  try {
    const out = execFileSync('reg', ['query', KEY, '/v', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = /REG_SZ\s+(.*)$/m.exec(out);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function regSet(name, data) {
  execFileSync('reg', ['add', KEY, '/v', name, '/t', 'REG_SZ', '/d', data, '/f'], { stdio: 'ignore' });
}

function regDelete(name) {
  try {
    execFileSync('reg', ['delete', KEY, '/v', name, '/f'], { stdio: 'ignore' });
  } catch {
    // already absent
  }
}

export async function gpuTarget() {
  const info = await detect();
  return join(info.spotify.path, 'Spotify.exe');
}

export async function gpuStatus() {
  const target = await gpuTarget();
  const value = regQuery(target);
  return {
    target,
    value,
    highPerformance: value === HIGH_PERFORMANCE,
    running: isSpotifyRunning(),
  };
}

export async function setHighPerformance(on = true) {
  const target = await gpuTarget();
  const previous = regQuery(target);
  await mkdir(BACKUP_DIR, { recursive: true });
  try {
    await readFile(BACKUP, 'utf8');
  } catch {
    await writeFile(BACKUP, JSON.stringify({ target, previous }, null, 2));
  }
  if (on) regSet(target, HIGH_PERFORMANCE);
  else if (previous === HIGH_PERFORMANCE) regDelete(target);
  return { ok: true, target, value: on ? HIGH_PERFORMANCE : null, previous };
}

export async function restoreGpu() {
  let backup;
  try {
    backup = JSON.parse(await readFile(BACKUP, 'utf8'));
  } catch {
    return { restored: false, reason: 'no gpu backup' };
  }
  if (backup.previous === null || backup.previous === undefined) regDelete(backup.target);
  else regSet(backup.target, backup.previous);
  await rm(BACKUP, { force: true });
  return { restored: true, target: backup.target, value: backup.previous };
}
