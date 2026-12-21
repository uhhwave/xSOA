// Builds the autoupdater manifest from release artifacts.
// Usage: node scripts/make-manifest.mjs <version> <output.json> key=path [key=path ...]
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

const [version, output, ...entries] = process.argv.slice(2);
if (!version || !output || !entries.length) {
  console.error('Usage: node scripts/make-manifest.mjs <version> <output.json> key=path ...');
  process.exit(1);
}

const assets = {};
for (const entry of entries) {
  const idx = entry.indexOf('=');
  if (idx < 0) continue;
  const key = entry.slice(0, idx);
  const file = entry.slice(idx + 1);
  const bytes = await readFile(file);
  const name = basename(file);
  assets[key] = {
    name,
    url: `https://github.com/uhhwave/xSOA/releases/download/v${version}/${name}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

await writeFile(output, JSON.stringify({ version, notes: null, assets }, null, 2) + '\n');
console.log(`Wrote ${output} with ${Object.keys(assets).length} assets`);
