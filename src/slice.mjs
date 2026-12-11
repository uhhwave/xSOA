// Print a slice of a bundled file at line:column (1-based, as reported by CDP).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { detect } from './detect.mjs';

export async function sliceAt(file, line, column, radius = 1400) {
  const info = await detect();
  const path = file.includes('\\') || file.includes('/') ? file : join(info.spotify.xpuiPath, file);
  const content = await readFile(path, 'utf8');
  const lines = content.split('\n');
  const text = lines[line - 1] ?? '';
  return {
    file: path,
    line,
    column,
    text: text.slice(Math.max(0, column - radius), Math.min(text.length, column + radius)),
  };
}

export function formatSlice(r) {
  return `${r.file} @${r.line}:${r.column}\n${r.text}`;
}
