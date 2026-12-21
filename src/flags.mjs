import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './detect.mjs';

const BACKUP = join(process.cwd(), '.xsoa-backup', 'flags.json');

// Flags are written to Spicetify's `spotify_launch_flags` (separator: "|") and
// take effect the next time Spotify is started through Spicetify.
//
// Deliberately NOT included:
//   --disable-renderer-backgrounding / --disable-backgrounding-occluded-windows
//   --disable-background-timer-throttling
// Those keep the renderer at full speed while Spotify is behind another window,
// which is pure waste for a music player (CPU + GPU + battery). They were in the
// first cut of this list; they are removed on `xsoa apply` and restored on
// `xsoa restore`.
export const SAFE_FLAGS = [
  '--disable-crash-reporting',
  '--disable-update-restarts',
  '--ignore-gpu-blocklist',
  '--enable-gpu-rasterization',
  '--enable-zero-copy',
  '--force_high_performance_gpu',
  '--enable-accelerated-video-decode',
  '--enable-accelerated-2d-canvas',
  '--disable-smooth-scrolling',
  '--disable-logging',
  '--log-level=3',
  '--disk-cache-size=536870912',
  '--js-flags=--expose-gc',
  // Chromium-level telemetry only: no domain reliability beacons and no
  // hyperlink auditing pings. App updates and Spotify networking stay on.
  '--disable-domain-reliability',
  '--no-pings',
  // Lets `xsoa runtime`, `xsoa hud`, `xsoa monitor` and `xsoa profile` attach to
  // the user's real session instead of an isolated benchmark instance.
  '--remote-debugging-port=8088',
];

export const FLAG_REASONS = {
  '--disable-crash-reporting': 'no crash-reporter IPC on errors',
  '--disable-update-restarts': 'no surprise restart mid-session',
  '--ignore-gpu-blocklist': 'never fall back to software GL because of a blocklist entry',
  '--enable-gpu-rasterization': 'raster tiles on the GPU',
  '--enable-zero-copy': 'zero-copy video/canvas uploads',
  '--force_high_performance_gpu': 'use the discrete GPU on hybrid laptops',
  '--enable-accelerated-video-decode': 'offload video decode (video podcasts/canvas) to the GPU',
  '--enable-accelerated-2d-canvas': 'offload 2D canvas drawing to the GPU',
  '--disable-smooth-scrolling': 'no animated scrolling in the renderer (matches the injected CSS)',
  '--disable-logging': 'stop chrome_debug.log from growing at megabytes per minute',
  '--log-level=3': 'only FATAL messages (the log was VERBOSE1)',
  '--disk-cache-size=536870912': '512 MB disk cache instead of the small default',
  '--js-flags=--expose-gc': 'lets the runtime run one GC pass once Spotify is hidden',
  '--disable-domain-reliability': 'no Chromium domain-reliability telemetry beacons',
  '--no-pings': 'no hyperlink auditing pings',
};

// Flags from earlier xSOA versions that we now consider harmful.
const RETIRED_FLAGS = [
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-background-timer-throttling',
];

function parseFlags(value) {
  return (value || '').split('|').map((f) => f.trim()).filter(Boolean);
}

async function replaceFlags(raw, flags) {
  const line = /^(\s*spotify_launch_flags\s*=\s*)(.*)$/mi;
  if (!line.test(raw)) return raw;
  return raw.replace(line, `$1${flags.join('|')}`);
}

export async function readFlags() {
  const raw = await readFile(paths.spicetifyConfig, 'utf8');
  const match = /^\s*spotify_launch_flags\s*=\s*(.*)$/mi.exec(raw);
  return parseFlags(match?.[1] ?? '');
}

export async function applySafeFlags() {
  const raw = await readFile(paths.spicetifyConfig, 'utf8');
  const match = /^\s*spotify_launch_flags\s*=\s*(.*)$/mi.exec(raw);
  const current = parseFlags(match?.[1] ?? '');
  const next = current.filter((f) => !RETIRED_FLAGS.includes(f));
  const added = [];
  for (const flag of SAFE_FLAGS) {
    if (!next.includes(flag)) {
      next.push(flag);
      added.push(flag);
    }
  }
  const removed = current.filter((f) => RETIRED_FLAGS.includes(f));
  await mkdir(join(process.cwd(), '.xsoa-backup'), { recursive: true });
  try {
    await readFile(BACKUP, 'utf8');
  } catch {
    await writeFile(BACKUP, JSON.stringify({ original: match?.[1] ?? '' }, null, 2));
  }
  await writeFile(paths.spicetifyConfig, await replaceFlags(raw, next));
  return { added, removed, total: next.length, flags: next };
}

export async function restoreFlags() {
  let original;
  try {
    original = JSON.parse(await readFile(BACKUP, 'utf8')).original;
  } catch {
    return { restored: false, reason: 'no flag backup' };
  }
  const raw = await readFile(paths.spicetifyConfig, 'utf8');
  await writeFile(paths.spicetifyConfig, await replaceFlags(raw, parseFlags(original)));
  await rm(BACKUP, { force: true });
  return { restored: true };
}
