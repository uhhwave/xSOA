// Print source context around regex matches inside a bundled JS file.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { detect } from './detect.mjs';

export async function inspect(file, pattern, limit = 8, context = 420) {
  const info = await detect();
  const path = file.includes('\\') || file.includes('/') ? file : join(info.spotify.xpuiPath, file);
  const content = await readFile(path, 'utf8');
  const re = new RegExp(pattern, 'g');
  const out = [];
  let match;
  while ((match = re.exec(content)) && out.length < limit) {
    const start = Math.max(0, match.index - context);
    const end = Math.min(content.length, match.index + match[0].length + context);
    out.push({ index: match.index, text: content.slice(start, end) });
  }
  return { file: path, totalMatches: out.length >= limit ? `${limit}+` : out.length, matches: out };
}

export function formatInspection(result) {
  const lines = [`${result.file} — matches: ${result.totalMatches}`];
  result.matches.forEach((m, i) => {
    lines.push(`\n--- match ${i + 1} @${m.index} ---\n${m.text}`);
  });
  return lines.join('\n');
}
