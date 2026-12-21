// Long-running live monitor: start once, signal via monitor-stop, then report.
import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CDP } from './cdp.mjs';
import { SCENARIO_SOURCE } from './scenarios.mjs';

const DIR = join(process.cwd(), 'benchmarks');
const READY = join(DIR, '.monitor-ready');
const STOP = join(DIR, '.monitor-stop');

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}

export async function startMonitor({ port = 8088 } = {}) {
  await mkdir(DIR, { recursive: true });
  await rm(STOP, { force: true });
  await rm(READY, { force: true });

  const cdp = await CDP.connect(port);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.evaluate(SCENARIO_SOURCE, false);

  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (p) => requests.set(p.requestId, { url: p.request.url, start: p.timestamp }));
  cdp.on('Network.loadingFinished', (p) => {
    const r = requests.get(p.requestId);
    if (r) {
      r.ms = Math.round((p.timestamp - r.start) * 1000);
      r.host = hostOf(r.url);
    }
  });

  const metricsBefore = (await cdp.send('Performance.getMetrics')).metrics;
  const windowStart = await cdp.evaluate('performance.now()', true);
  const loafBase = await cdp.evaluate('window.__xsoa && window.__xsoa.loafCount ? window.__xsoa.loafCount() : 0', true);
  await cdp.send('Profiler.start');
  const startedAt = Date.now();
  await writeFile(READY, String(startedAt));

  while (true) {
    let stopped = false;
    try {
      await readFile(STOP);
      stopped = true;
    } catch {
      // keep monitoring
    }
    if (stopped) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  const { profile } = await cdp.send('Profiler.stop');
  const metricsAfter = (await cdp.send('Performance.getMetrics')).metrics;
  const allLongTasks =
    (await cdp.evaluate(
      'window.__xsoaRuntime ? (window.__xsoaLongTasks || []) : (window.__xsoaBenchLongTasks || window.__xsoaLongTasks || [])',
      true,
    )) || [];
  const longTasks = allLongTasks.filter((t) => t.start >= windowStart);
  const loaf =
    (await cdp.evaluate(
      `window.__xsoa && window.__xsoa.loaf ? window.__xsoa.loaf(${Number(loafBase) || 0}) : null`,
      true,
    )) || null;
  cdp.close();

  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const hot = new Map();
  let totalSelf = 0;
  (profile.samples || []).forEach((id, i) => {
    const node = nodes.get(id);
    if (!node) return;
    const us = profile.timeDeltas?.[i] ?? 0;
    totalSelf += us;
    const f = node.callFrame;
    let name = f.url || '(anonymous)';
    try {
      name = new URL(name).pathname.split('/').pop() || name;
    } catch {}
    const key = `${name} :: ${f.functionName || '(anonymous)'} @${f.lineNumber + 1}:${f.columnNumber + 1}`;
    hot.set(key, (hot.get(key) ?? 0) + us);
  });

  const hosts = new Map();
  for (const r of requests.values()) {
    if (r.ms === undefined) continue;
    const cur = hosts.get(r.host) ?? { count: 0, ms: 0 };
    cur.count++;
    cur.ms += r.ms;
    hosts.set(r.host, cur);
  }

  const mapMetrics = (list) => Object.fromEntries(list.map((m) => [m.name, m.value]));
  const before = mapMetrics(metricsBefore);
  const after = mapMetrics(metricsAfter);

  const payload = {
    startedAt: new Date(startedAt).toISOString(),
    stoppedAt: new Date().toISOString(),
    durationSec: Math.round((Date.now() - startedAt) / 1000),
    totalSelfMs: Math.round(totalSelf / 1000),
    topFunctions: [...hot.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([name, us]) => ({ name, selfMs: Math.round(us / 1000), share: +((us / totalSelf) * 100).toFixed(1) })),
    longTasks: {
      count: longTasks.length,
      maxMs: longTasks.reduce((m, t) => Math.max(m, t.duration), 0),
      totalMs: longTasks.reduce((s, t) => s + t.duration, 0),
      top: longTasks.slice().sort((a, b) => b.duration - a.duration).slice(0, 15),
    },
    loaf,
    metrics: Object.fromEntries(
      ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount', 'Nodes', 'JSEventListeners'].map((n) => [
        n,
        /Duration/.test(n) ? Math.round(((after[n] ?? 0) - (before[n] ?? 0)) * 1000) : Math.round((after[n] ?? 0) - (before[n] ?? 0)),
      ]),
    ),
    networkByHost: Object.fromEntries(
      [...hosts.entries()].map(([h, v]) => [h, { requests: v.count, avgMs: Math.round(v.ms / v.count) }]),
    ),
  };

  const file = join(DIR, `monitor-${Date.now()}.json`);
  await writeFile(file, JSON.stringify(payload, null, 2));
  await rm(STOP, { force: true });
  await rm(READY, { force: true });
  return { ...payload, file };
}

export function formatMonitor(payload) {
  const lines = [
    `Live monitor: ${payload.durationSec}s, sampled self time ${payload.totalSelfMs}ms`,
    `Long tasks: ${payload.longTasks.count} total, max ${payload.longTasks.maxMs}ms, sum ${payload.longTasks.totalMs}ms`,
    `Script duration: ${payload.metrics.ScriptDuration}ms | Layout: ${payload.metrics.LayoutDuration}ms | RecalcStyle: ${payload.metrics.RecalcStyleDuration}ms`,
  ];
  if (payload.loaf) {
    const l = payload.loaf;
    lines.push(
      `Long animation frames: ${l.frames} | style/layout ${l.styleLayoutMs}ms | blocking ${l.blockingMs}ms | max ${l.maxMs}ms`,
    );
    for (const s of l.topScripts.slice(0, 8)) {
      lines.push(
        `  ${String(s.totalMs).padStart(6)} ms (${String(s.forcedMs).padStart(5)} ms forced)  ${s.name}`,
      );
    }
    for (const i of (l.topInvocations ?? []).slice(0, 5)) {
      lines.push(`  invoker ${String(i.totalMs).padStart(5)} ms (${i.calls}x)  ${i.invoker}`);
    }
  }
  lines.push('', 'Top self-time functions:');
  for (const h of payload.topFunctions.slice(0, 20)) {
    lines.push(`  ${String(h.selfMs).padStart(6)} ms ${String(h.share).padStart(5)}%  ${h.name}`);
  }
  lines.push('', 'Top hosts by requests:');
  for (const [host, v] of Object.entries(payload.networkByHost).sort((a, b) => b[1].requests - a[1].requests).slice(0, 8)) {
    lines.push(`  ${host.padEnd(36)} ${String(v.requests).padStart(4)} req  avg ${v.avgMs} ms`);
  }
  lines.push(`\nSaved: ${payload.file}`);
  return lines.join('\n');
}
