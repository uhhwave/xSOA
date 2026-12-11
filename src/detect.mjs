import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const appData = process.env.APPDATA || join(process.env.USERPROFILE, 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA || join(process.env.USERPROFILE, 'AppData', 'Local');

export const paths = {
  spicetifyConfig: join(appData, 'spicetify', 'config-xpui.ini'),
  spicetifyDir: join(appData, 'spicetify'),
  spicetifyExe: join(localAppData, 'spicetify', 'spicetify.exe'),
  backupDir: join(appData, 'spicetify', 'Backup'),
  customApps: join(appData, 'spicetify', 'CustomApps'),
  extensions: join(appData, 'spicetify', 'Extensions'),
};

function parseIni(text) {
  const result = {};
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1];
      result[section] ??= {};
      continue;
    }
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    (result[section] ??= {})[key] = value;
  }
  return result;
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function readVersion(prefsPath) {
  try {
    const text = await readFile(prefsPath, 'utf8');
    const match = /app\.last-launched-version\s*=\s*"([^"]+)"/.exec(text);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

async function readSpicetifyVersion() {
  try {
    const { execFileSync } = await import('node:child_process');
    return execFileSync(paths.spicetifyExe, ['-v'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export async function detect() {
  const iniText = await readFile(paths.spicetifyConfig, 'utf8').catch(() => '');
  const ini = parseIni(iniText);
  const setting = ini.Setting ?? {};
  const backup = ini.Backup ?? {};
  const patch = ini.Patch ?? {};
  const additional = ini.AdditionalOptions ?? {};
  const preprocess = ini.Preprocesses ?? {};

  const spotifyPath = setting.spotify_path || '';
  const appsPath = join(spotifyPath, 'Apps');
  const xpuiPath = join(appsPath, 'xpui');
  const applied = await exists(join(xpuiPath, 'index.html'));

  const result = {
    detectedAt: new Date().toISOString(),
    spicetify: {
      version: await readSpicetifyVersion(),
      config: paths.spicetifyConfig,
      backupVersion: backup.version || null,
      backupWith: backup.with || null,
      launchFlags: setting.spotify_launch_flags || '',
      applied,
    },
    spotify: {
      path: spotifyPath,
      appsPath,
      xpuiPath,
      prefsPath: setting.prefs_path || join(spotifyPath, 'prefs'),
      version: await readVersion(setting.prefs_path || join(spotifyPath, 'prefs')),
      stockBackup: await exists(join(paths.backupDir, 'xpui.spa')),
    },
    mods: {
      extensions: (additional.extensions || '').split('|').filter(Boolean),
      customApps: (additional.custom_apps || '').split('|').filter(Boolean),
      sidebarConfig: additional.sidebar_config === '1',
      homeConfig: additional.home_config === '1',
      experimentalFeatures: additional.experimental_features === '1',
      injectCss: setting.inject_css === '1',
      replaceColors: setting.replace_colors === '1',
    },
    preprocess: {
      disableSentry: preprocess.disable_sentry === '1',
      disableUiLogging: preprocess.disable_ui_logging === '1',
      exposeApis: preprocess.expose_apis === '1',
    },
    patchKeys: Object.keys(patch),
  };
  return result;
}

export function formatDetect(info) {
  const lines = [];
  lines.push(`Spicetify : ${info.spicetify.version ?? 'not found'}  (applied: ${info.spicetify.applied})`);
  lines.push(`Spotify   : ${info.spotify.version ?? 'unknown'}  @ ${info.spotify.path}`);
  lines.push(`Flags     : ${info.spicetify.launchFlags || '(none)'}`);
  lines.push(`Mods      : ${info.mods.extensions.join(', ') || '(none)'} | ${info.mods.customApps.join(', ') || '(none custom apps)'}`);
  lines.push(`Helpers   : homeConfig=${info.mods.homeConfig} expFeatures=${info.mods.experimentalFeatures} sidebarConfig=${info.mods.sidebarConfig}`);
  lines.push(`Preprocess: disableSentry=${info.preprocess.disableSentry} disableUiLogging=${info.preprocess.disableUiLogging}`);
  lines.push(`Stock backup available: ${info.spotify.stockBackup}`);
  return lines.join('\n');
}
