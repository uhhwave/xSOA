import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CDP } from './cdp.mjs';
import { SCENARIO_SOURCE } from './scenarios.mjs';

function basename(url) {
  try {
    const path = new URL(url).pathname;
    return path.split('/').pop() || url;
  } catch {
    return url || '(anonymous)';
  }
}

export async function profileScenario({ port = 8088, scenario = 'nav', outDir = 'benchmarks' } = {}) {
  const cdp = await CDP.connect(port);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.evaluate(SCENARIO_SOURCE, false);

  await cdp.send('Profiler.start');
  const result = await cdp.evaluate(`window.__xsoaScenarios.run(${JSON.stringify(scenario)})`, true);
  const { profile } = await cdp.send('Profiler.stop');
  cdp.close();

  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const hot = new Map();
  let totalSelf = 0;
  (profile.samples || []).forEach((id, i) => {
    const node = nodes.get(id);
    if (!node) return;
    const us = profile.timeDeltas?.[i] ?? 0;
    totalSelf += us;
    const frame = node.callFrame;
    const key = `${basename(frame.url)} :: ${frame.functionName || '(anonymous)'} @${frame.lineNumber + 1}:${frame.columnNumber + 1}`;
    hot.set(key, (hot.get(key) ?? 0) + us);
  });

  const top = [...hot.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([name, us]) => ({ name, selfMs: Math.round(us / 1000), share: totalSelf ? +((us / totalSelf) * 100).toFixed(1) : 0 }));

  const payload = { scenario, recordedAt: new Date().toISOString(), totalSelfMs: Math.round(totalSelf / 1000), scenarioResult: result, top };
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, `profile-${scenario}-${Date.now()}.json`);
  await writeFile(file, JSON.stringify(payload, null, 2));
  return { ...payload, file };
}

export function formatProfile(payload) {
  const lines = [`CPU profile: ${payload.scenario}  (self time sampled: ${payload.totalSelfMs} ms)`];
  for (const h of payload.top) {
    lines.push(`  ${String(h.selfMs).padStart(6)} ms ${String(h.share).padStart(5)}%  ${h.name}`);
  }
  lines.push(`\nSaved: ${payload.file}`);
  return lines.join('\n');
}
