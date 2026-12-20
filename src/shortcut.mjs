// Launch entries: Windows shortcuts and the autostart Run key.
//
// Spicetify's `spotify_launch_flags` only apply when Spicetify itself restarts
// Spotify. Clicking the desktop / Start Menu shortcut or letting Windows
// autostart Spotify ignores them, so the xSOA flags (GPU, logging, CDP) would
// silently not apply on a normal launch. These helpers add the flags to the
// existing Spotify shortcuts and Run key and restore the exact previous values
// on `xsoa restore`.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, rm, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { detect } from './detect.mjs';
import { SAFE_FLAGS } from './flags.mjs';

const BACKUP_DIR = join(process.cwd(), '.xsoa-backup');
const BACKUP = join(BACKUP_DIR, 'shortcut.json');
const LAUNCH_BACKUP = join(BACKUP_DIR, 'shortcuts.json');

function desktopDir() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', '[Environment]::GetFolderPath("Desktop")'], {
      encoding: 'utf8',
    });
    return out.trim();
  } catch {
    return join(process.env.USERPROFILE, 'Desktop');
  }
}

function ps(script, payload) {
  return execFileSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: payload === undefined ? process.env : { ...process.env, XSOA_PAYLOAD: JSON.stringify(payload) },
  });
}

/* ------------------------------------------------------------------ *
 * Standalone desktop shortcut (`xsoa shortcut`)
 * ------------------------------------------------------------------ */

export async function createShortcut(extraArgs = []) {
  const info = await detect();
  const exe = join(info.spotify.path, 'Spotify.exe');
  const flags = [
    ...info.spicetify.launchFlags.split('|').map((f) => f.trim()).filter(Boolean),
    ...extraArgs,
  ];
  const args = flags.join(' ');
  const dir = desktopDir();
  const lnk = join(dir, 'Spotify (xSOA).lnk');
  await mkdir(BACKUP_DIR, { recursive: true });
  await writeFile(BACKUP, JSON.stringify({ lnk }));

  const escapedLnk = lnk.replace(/'/g, "''");
  const escapedExe = exe.replace(/'/g, "''");
  const escapedArgs = args.replace(/'/g, "''");
  ps(
    `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${escapedLnk}');` +
      `$s.TargetPath='${escapedExe}';$s.Arguments='${escapedArgs}';` +
      `$s.WorkingDirectory='${info.spotify.path.replace(/'/g, "''")}';` +
      `$s.IconLocation='${escapedExe},0';$s.Description='Spotify with xSOA performance flags';$s.Save()`,
  );
  return { ok: true, lnk, args };
}

export async function removeShortcut() {
  let data;
  try {
    data = JSON.parse(await readFile(BACKUP, 'utf8'));
  } catch {
    return { restored: false, reason: 'no shortcut backup' };
  }
  await rm(data.lnk, { force: true });
  await rm(BACKUP, { force: true });
  return { restored: true, removed: data.lnk };
}

/* ------------------------------------------------------------------ *
 * Existing launch entry points
 * ------------------------------------------------------------------ */

const SCAN_SCRIPT = `
$sh = New-Object -ComObject WScript.Shell
$dirs = @(
  "$env:USERPROFILE\\Desktop",
  "$env:PUBLIC\\Desktop",
  "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs",
  "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
  "$env:APPDATA\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar",
  "$env:APPDATA\\Microsoft\\Internet Explorer\\Quick Launch"
)
$seen = @{}
$shortcuts = @()
foreach ($d in $dirs) {
  if (Test-Path -LiteralPath $d) {
    Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {
      $p = $_.FullName
      if (-not $seen.ContainsKey($p)) {
        $seen[$p] = $true
        try {
          $s = $sh.CreateShortcut($p)
          if ($s.TargetPath -match '\\\\Spotify\\.exe$') { $shortcuts += @{ lnk = $p; args = [string]$s.Arguments } }
        } catch {}
      }
    }
  }
}
$run = $null
try {
  $v = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'Spotify' -ErrorAction Stop).Spotify
  if ($v) { $run = @{ name = 'Spotify'; path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; value = [string]$v } }
} catch {}
@{ shortcuts = @($shortcuts); run = $run } | ConvertTo-Json -Depth 4 -Compress
`;

const APPLY_SCRIPT = `
$payload = $env:XSOA_PAYLOAD | ConvertFrom-Json
$sh = New-Object -ComObject WScript.Shell
foreach ($i in @($payload.shortcuts)) {
  if (-not $i) { continue }
  $s = $sh.CreateShortcut([string]$i.lnk)
  $s.Arguments = [string]$i.args
  $s.Save()
}
if ($payload.run) {
  Set-ItemProperty -Path ([string]$payload.run.path) -Name ([string]$payload.run.name) -Value ([string]$payload.run.value)
}
`;

function splitTokens(value) {
  return (value || '').match(/"[^"]*"|\S+/g) || [];
}

function mergeFlags(existing, flags) {
  const tokens = splitTokens(existing);
  let out = (existing || '').trim();
  for (const flag of flags) {
    if (tokens.includes(flag)) continue;
    out = out ? `${out} ${flag}` : flag;
    tokens.push(flag);
  }
  return out;
}

async function scanLaunchEntries() {
  const raw = ps(SCAN_SCRIPT).trim();
  if (!raw) return { shortcuts: [], run: null };
  const parsed = JSON.parse(raw);
  const shortcuts = (Array.isArray(parsed.shortcuts) ? parsed.shortcuts : parsed.shortcuts ? [parsed.shortcuts] : []).map(
    (s) => ({ lnk: String(s.lnk), args: String(s.args ?? '') }),
  );
  const run = parsed.run ? { name: String(parsed.run.name), path: String(parsed.run.path), value: String(parsed.run.value ?? '') } : null;
  return { shortcuts, run };
}

function applyLaunchPayload(payload) {
  ps(APPLY_SCRIPT, payload);
}

function samePath(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Add the xSOA flags to every Spotify shortcut on the machine and to the
 * Spotify autostart Run entry, remembering the original arguments so
 * restoreLaunchShortcuts() can put them back byte for byte.
 */
export async function applyLaunchShortcuts(flags = SAFE_FLAGS) {
  const found = await scanLaunchEntries();
  await mkdir(BACKUP_DIR, { recursive: true });

  let backup;
  let backupDirty = false;
  try {
    backup = JSON.parse(await readFile(LAUNCH_BACKUP, 'utf8'));
    if (!Array.isArray(backup.shortcuts)) backup.shortcuts = [];
  } catch {
    backup = { shortcuts: [], runValue: null };
    backupDirty = true;
  }

  const payload = { shortcuts: [], run: null };
  const updated = [];

  for (const current of found.shortcuts) {
    let entry = backup.shortcuts.find((e) => samePath(e.lnk, current.lnk));
    if (!entry) {
      entry = { lnk: current.lnk, originalArgs: current.args };
      backup.shortcuts.push(entry);
      backupDirty = true;
    }
    const next = mergeFlags(entry.originalArgs, flags);
    if (next === current.args) continue;
    payload.shortcuts.push({ lnk: current.lnk, args: next });
    updated.push(current.lnk);
  }

  let runUpdated = false;
  if (found.run) {
    if (!backup.runValue) {
      backup.runValue = { ...found.run };
      backupDirty = true;
    }
    const next = mergeFlags(backup.runValue.value, flags);
    if (next !== found.run.value) {
      payload.run = { path: found.run.path, name: found.run.name, value: next };
      runUpdated = true;
    }
  }

  if (payload.shortcuts.length || payload.run) applyLaunchPayload(payload);
  if (backupDirty) await writeFile(LAUNCH_BACKUP, JSON.stringify(backup, null, 2));

  return { ok: true, found: found.shortcuts.length, updated, runUpdated };
}

export async function restoreLaunchShortcuts() {
  let backup;
  try {
    backup = JSON.parse(await readFile(LAUNCH_BACKUP, 'utf8'));
  } catch {
    return { restored: false, reason: 'no launch entry backup' };
  }

  const payload = { shortcuts: [], run: null };
  for (const entry of backup.shortcuts ?? []) {
    const exists = await stat(entry.lnk).then(
      () => true,
      () => false,
    );
    if (exists) payload.shortcuts.push({ lnk: entry.lnk, args: entry.originalArgs });
  }
  if (backup.runValue) {
    payload.run = { path: backup.runValue.path, name: backup.runValue.name, value: backup.runValue.value };
  }

  if (payload.shortcuts.length || payload.run) applyLaunchPayload(payload);
  await rm(LAUNCH_BACKUP, { force: true });
  return { restored: true, shortcuts: payload.shortcuts.length, autostart: !!payload.run };
}

export async function launchEntriesStatus() {
  try {
    const backup = JSON.parse(await readFile(LAUNCH_BACKUP, 'utf8'));
    return { patched: true, shortcuts: backup.shortcuts?.filter((s) => s.originalArgs !== undefined).map((s) => s.lnk) ?? [], autostart: !!backup.runValue };
  } catch {
    return { patched: false, shortcuts: [], autostart: false };
  }
}
