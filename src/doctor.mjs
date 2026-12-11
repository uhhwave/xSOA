import { readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { paths } from './detect.mjs';

const HOT_PATTERNS = {
  mutationObserver: /MutationObserver/g,
  getComputedStyle: /getComputedStyle\(/g,
  interval: /setInterval\(/g,
  querySelectorAll: /querySelectorAll\(/g,
  raf: /requestAnimationFrame\(/g,
};

const HEAVY_CSS = {
  backdropFilter: /backdrop-filter/gi,
  blur: /filter\s*:\s*blur/gi,
  willChange: /will-change/gi,
  boxShadow: /box-shadow/gi,
};

function count(content, regex) {
  return (content.match(regex) || []).length;
}

async function jsFilesIn(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const out = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        out.push(...(await jsFilesIn(join(dir, entry.name))));
      } else if (entry.name.endsWith('.js')) {
        out.push(join(dir, entry.name));
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function scanFile(file, label) {
  const content = await readFile(file, 'utf8').catch(() => '');
  const size = Buffer.byteLength(content);
  const counts = Object.fromEntries(
    Object.entries(HOT_PATTERNS).map(([name, regex]) => [name, count(content, regex)]),
  );
  const score = Math.round(
    counts.mutationObserver * 8 +
      counts.getComputedStyle * 3 +
      counts.interval * 4 +
      counts.querySelectorAll * 2 +
      Math.min(size / 1024 / 100, 30),
  );
  return { file, label, sizeKB: Math.round(size / 1024), ...counts, score };
}

async function startupScripts(xpuiPath) {
  const html = await readFile(join(xpuiPath, 'index.html'), 'utf8').catch(() => '');
  const scripts = [...html.matchAll(/<script[^>]+src=['"]([^'"]+)['"][^>]*>/gi)].map((m) => m[1]);
  const out = [];
  for (const src of scripts) {
    const file = join(xpuiPath, src.replace(/^\//, '').replace(/\//g, '\\'));
    const info = await scanFile(file, src);
    out.push(info);
  }
  return out.sort((a, b) => b.sizeKB - a.sizeKB);
}

export async function doctor(info) {
  const xpui = info.spotify.xpuiPath;
  const bundleFiles = await jsFilesIn(xpui);
  const bundle = [];
  for (const file of bundleFiles) {
    const size = (await readFile(file).catch(() => Buffer.alloc(0))).length;
    if (size < 12 * 1024) continue;
    bundle.push(await scanFile(file, basename(file)));
  }
  bundle.sort((a, b) => b.score - a.score);

  const startup = await startupScripts(xpui);

  const cssFiles = ['xpui-snapshot.css', 'pip-mini-player-snapshot.css', 'user.css', 'colors.css'];
  const css = [];
  for (const name of cssFiles) {
    const content = await readFile(join(xpui, name), 'utf8').catch(() => '');
    if (!content) continue;
    css.push({
      name,
      sizeKB: Math.round(Buffer.byteLength(content) / 1024),
      ...Object.fromEntries(Object.entries(HEAVY_CSS).map(([k, re]) => [k, count(content, re)])),
    });
  }

  const modFiles = [];
  for (const dir of [join(paths.spicetifyDir, 'jsHelper'), paths.extensions, paths.customApps]) {
    for (const file of await jsFilesIn(dir)) {
      const size = (await readFile(file).catch(() => Buffer.alloc(0))).length;
      if (size < 8 * 1024) continue;
      modFiles.push(await scanFile(file, file.replace(paths.spicetifyDir + '\\', '')));
    }
  }
  modFiles.sort((a, b) => b.sizeKB - a.sizeKB);

  return { startup, hotBundle: bundle.slice(0, 15), css, mods: modFiles.slice(0, 15) };
}

export function formatDoctor(report) {
  const lines = [];
  lines.push('== Scripts injected at startup (index.html) ==');
  for (const s of report.startup) {
    lines.push(`  ${String(s.sizeKB).padStart(6)} KB  ${s.label}`);
  }
  lines.push('\n== Hottest Spotify bundle files (heuristic) ==');
  lines.push('  score  MO  GCS  INT  QSA    KB  file');
  for (const s of report.hotBundle) {
    lines.push(
      `  ${String(s.score).padStart(5)}  ${String(s.mutationObserver).padStart(2)}  ${String(s.getComputedStyle).padStart(3)}  ${String(s.interval).padStart(3)}  ${String(s.querySelectorAll).padStart(3)}  ${String(s.sizeKB).padStart(5)}  ${s.label}`,
    );
  }
  lines.push('\n== Heavy CSS patterns ==');
  for (const c of report.css) {
    lines.push(
      `  ${c.name}: ${c.sizeKB} KB, backdrop-filter=${c.backdropFilter}, blur=${c.blur}, will-change=${c.willChange}, box-shadow=${c.boxShadow}`,
    );
  }
  lines.push('\n== Largest mod scripts ==');
  for (const m of report.mods) {
    lines.push(
      `  ${String(m.sizeKB).padStart(6)} KB  MO=${m.mutationObserver} GCS=${m.getComputedStyle} INT=${m.interval}  ${m.label}`,
    );
  }
  return lines.join('\n');
}
