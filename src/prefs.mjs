// Spotify preference file editor with a single rolling backup.
// Spotify rewrites `prefs` on exit, so edits only stick while it is closed.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { detect } from './detect.mjs';

const BACKUP_DIR = join(process.cwd(), '.xsoa-backup');
const BACKUP = join(BACKUP_DIR, 'prefs.json');

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSpotifyRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Spotify.exe', '/NH'], { encoding: 'utf8' });
    return /Spotify\.exe/i.test(out);
  } catch {
    return false;
  }
}

export async function readPrefs() {
  const info = await detect();
  const path = info.spotify.prefsPath;
  const raw = await readFile(path, 'utf8').catch(() => null);
  if (raw === null) return { path, raw: null, values: {} };
  const values = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    values[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { path, raw, values };
}

/**
 * Update one or more `key=value` prefs. Cleans surrounding quotes from values
 * already in the file. Creates a backup of the whole file on first edit so
 * `restorePrefs()` puts it back byte for byte.
 */
export async function setPrefs(updates, { force = false } = {}) {
  const { path, raw } = await readPrefs();
  if (raw === null) throw new Error(`prefs file not found: ${path}`);

  let next = raw;
  const changed = [];
  for (const [key, value] of Object.entries(updates)) {
    const line = new RegExp(`^(\\s*${escapeRe(key)}\\s*=)(.*)$`, 'm');
    const current = line.exec(next)?.[2]?.trim();
    if (current === String(value)) continue;
    if (line.test(next)) next = next.replace(line, `$1${value}`);
    else next = `${next.replace(/\s*$/, '')}\n${key}=${value}\n`;
    changed.push(key);
  }
  if (!changed.length) return { ok: true, changed, path };
  if (!force && isSpotifyRunning()) {
    return { ok: false, reason: 'Spotify is running — close it first (it rewrites prefs on exit)' };
  }

  await mkdir(BACKUP_DIR, { recursive: true });
  try {
    await readFile(BACKUP, 'utf8');
  } catch {
    await writeFile(BACKUP, JSON.stringify({ path, original: raw }, null, 2));
  }

  await writeFile(path, next);
  return { ok: true, changed, path };
}

export async function restorePrefs() {
  let backup;
  try {
    backup = JSON.parse(await readFile(BACKUP, 'utf8'));
  } catch {
    return { restored: false, reason: 'no prefs backup' };
  }
  if (isSpotifyRunning()) {
    return { restored: false, reason: 'Spotify is running — close it first' };
  }
  await writeFile(backup.path, backup.original);
  await rm(BACKUP, { force: true });
  return { restored: true, path: backup.path };
}

export async function prefsStatus() {
  const { path, values } = await readPrefs();
  return {
    path,
    hardwareAcceleration: values['ui.hardware_acceleration'] ?? '(default: true)',
    running: isSpotifyRunning(),
  };
}
