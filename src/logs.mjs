// chrome_debug.log inspection and rotation.
// CEF writes this file at VERBOSE1, so it grows to hundreds of MB and
// Spotify keeps appending to it for the whole session (megabytes per minute
// of I/O). `--log-level=3` stops the growth; this module reports what is in
// the file and can truncate it.
import { stat, writeFile, truncate } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

export function logPath() {
  const local = process.env.LOCALAPPDATA || join(process.env.USERPROFILE, 'AppData', 'Local');
  return join(local, 'Spotify', 'chrome_debug.log');
}

function normaliseMessage(text) {
  return text
    .replace(/\\"/g, '"')
    .replace(/\\n/g, ' ')
    .replace(/%c/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
}

/**
 * Stream the log once and summarise it.
 * Returns counts for verbose/console lines plus the most repeated console
 * messages, which is where mod debug logging shows up.
 */
export async function reportLogs({ top = 10, sample = 0 } = {}) {
  const path = logPath();
  const st = await stat(path).catch(() => null);
  if (!st) return { path, exists: false };

  const counts = { lines: 0, verbose: 0, console: 0, errors: 0, sampled: 0 };
  const messages = new Map();

  const rl = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    counts.lines++;
    if (line.includes(':VERBOSE')) counts.verbose++;
    if (line.includes(':ERROR')) counts.errors++;
    const consoleIdx = line.indexOf(':CONSOLE');
    if (consoleIdx !== -1) {
      counts.console++;
      const quote = line.indexOf('"', consoleIdx);
      if (quote !== -1) {
        const end = line.lastIndexOf('", source:');
        const raw = end > quote ? line.slice(quote + 1, end) : line.slice(quote + 1, quote + 120);
        const key = normaliseMessage(raw);
        messages.set(key, (messages.get(key) ?? 0) + 1);
      }
    }
    if (sample && counts.lines >= sample) break;
    counts.sampled++;
  }

  const topMessages = [...messages.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([message, count]) => ({ message, count }));

  return {
    path,
    exists: true,
    sizeMB: +(st.size / 1048576).toFixed(1),
    modifiedAt: st.mtime.toISOString(),
    counts,
    topMessages,
  };
}

export async function truncateLogs() {
  const path = logPath();
  const st = await stat(path).catch(() => null);
  if (!st) return { ok: false, reason: 'log not found' };
  const freedMB = +(st.size / 1048576).toFixed(1);
  try {
    await truncate(path, 0);
    return { ok: true, freedMB, path };
  } catch (err) {
    return { ok: false, reason: 'could not truncate (close Spotify first): ' + err.message };
  }
}

export function formatLogReport(report) {
  if (!report.exists) return `No chrome_debug.log at ${report.path}`;
  const lines = [
    `chrome_debug.log  ${report.sizeMB} MB  (last written ${report.modifiedAt})`,
    `  lines ${report.counts.lines.toLocaleString()} | VERBOSE ${report.counts.verbose.toLocaleString()} | CONSOLE ${report.counts.console.toLocaleString()} | ERROR ${report.counts.errors.toLocaleString()}`,
  ];
  if (report.topMessages.length) {
    lines.push('', 'Top console messages:');
    for (const m of report.topMessages) {
      lines.push(`  ${String(m.count).padStart(6)}x  ${m.message}`);
    }
  }
  return lines.join('\n');
}
