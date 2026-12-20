import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CDP } from './cdp.mjs';
import { SCENARIO_SOURCE } from './scenarios.mjs';

const METRIC_NAMES = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount', 'Nodes', 'JSEventListeners'];

function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function metricsToMap(list) {
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

function metricDeltas(before, after) {
  const b = metricsToMap(before);
  const a = metricsToMap(after);
  const out = {};
  for (const name of METRIC_NAMES) {
    const d = (a[name] ?? 0) - (b[name] ?? 0);
    out[name] = /Duration/.test(name) ? Math.round(d * 1000) : Math.round(d);
  }
  return out;
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}

export async function runBench({ port = 8088, runs = 5, scenarios = ['nav', 'search', 'playlist'], label = 'run', outDir } = {}) {
  const cdp = await CDP.connect(port);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  await cdp.evaluate(SCENARIO_SOURCE, false);

  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (p) => {
    requests.set(p.requestId, { url: p.request.url, start: p.timestamp });
  });
  cdp.on('Network.loadingFinished', (p) => {
    const r = requests.get(p.requestId);
    if (r) {
      r.ms = Math.round((p.timestamp - r.start) * 1000);
      r.host = hostOf(r.url);
      r.size = p.encodedDataLength;
    }
  });
  cdp.on('Network.loadingFailed', (p) => {
    const r = requests.get(p.requestId);
    if (r) r.failed = true;
  });

  const raw = [];
  for (const scenario of scenarios) {
    for (let i = 0; i <= runs; i++) {
      const warmup = i === 0;
      requests.clear();
      const before = (await cdp.send('Performance.getMetrics')).metrics;
      let result;
      try {
        result = await cdp.evaluate(`window.__xsoaScenarios.run(${JSON.stringify(scenario)})`, true);
      } catch (err) {
        result = { name: scenario, error: String(err) };
      }
      const after = (await cdp.send('Performance.getMetrics')).metrics;
      if (!warmup) {
        raw.push({
          scenario,
          iteration: i,
          ...result,
          metrics: metricDeltas(before, after),
          network: [...requests.values()].filter((r) => r.ms !== undefined || r.failed),
        });
      }
    }
  }
  cdp.close();

  const summary = {};
  for (const scenario of scenarios) {
    const rows = raw.filter((r) => r.scenario === scenario && r.total !== undefined);
    const hosts = new Map();
    for (const row of rows) {
      for (const req of row.network) {
        const cur = hosts.get(req.host) ?? { count: 0, totalMs: 0 };
        cur.count++;
        cur.totalMs += req.ms ?? 0;
        hosts.set(req.host, cur);
      }
    }
    summary[scenario] = {
      runs: rows.length,
      successfulSteps: rows.reduce((n, r) => n + r.steps.filter((s) => s.ok).length, 0),
      totalSteps: rows.reduce((n, r) => n + r.steps.length, 0),
      medianTotalMs: median(rows.map((r) => r.total)),
      medianMaxLongTaskMs: median(rows.map((r) => r.maxLongTask)),
      medianLongTasks: median(rows.map((r) => r.longTaskCount)),
      medianTaskDurationMs: median(rows.map((r) => r.metrics.TaskDuration)),
      medianScriptDurationMs: median(rows.map((r) => r.metrics.ScriptDuration)),
      medianLayoutDurationMs: median(rows.map((r) => r.metrics.LayoutDuration)),
      steps: Object.fromEntries(
        (rows[0]?.steps ?? []).map((s) => [s.label, { medianMs: median(rows.map((r) => r.steps.find((x) => x.label === s.label)?.ms)), okRate: rows.filter((r) => r.steps.find((x) => x.label === s.label)?.ok).length / rows.length }]),
      ),
      networkByHost: Object.fromEntries(
        [...hosts.entries()].map(([host, v]) => [host, { requests: Math.round(v.count / rows.length), avgMs: Math.round(v.totalMs / v.count) }]),
      ),
    };
  }

  const payload = { label, recordedAt: new Date().toISOString(), port, runs, summary, raw };
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    const file = join(outDir, `result-${label}-${Date.now()}.json`);
    await writeFile(file, JSON.stringify(payload, null, 2));
    payload.file = file;
  }
  return payload;
}

export function formatBench(payload) {
  const lines = [`Benchmark: ${payload.label}  (${payload.runs} runs per scenario)`];
  for (const [name, s] of Object.entries(payload.summary)) {
    lines.push(`\n-- ${name} --`);
    lines.push(`  total median      : ${s.medianTotalMs ?? 'n/a'} ms`);
    lines.push(`  max long task     : ${s.medianMaxLongTaskMs ?? 'n/a'} ms  (count ${s.medianLongTasks ?? 'n/a'})`);
    lines.push(`  script duration   : ${s.medianScriptDurationMs ?? 'n/a'} ms`);
    lines.push(`  layout duration   : ${s.medianLayoutDurationMs ?? 'n/a'} ms`);
    lines.push(`  successful steps  : ${s.successfulSteps}/${s.totalSteps}`);
    for (const [step, v] of Object.entries(s.steps)) {
      lines.push(`    ${step.padEnd(26)} ${String(v.medianMs).padStart(6)} ms  ok=${Math.round(v.okRate * 100)}%`);
    }
    const hosts = Object.entries(s.networkByHost).sort((a, b) => b[1].requests - a[1].requests).slice(0, 6);
    if (hosts.length) {
      lines.push('  network (top hosts):');
      for (const [host, v] of hosts) lines.push(`    ${host.padEnd(34)} ${String(v.requests).padStart(3)} req  avg ${v.avgMs} ms`);
    }
  }
  if (payload.file) lines.push(`\nSaved raw data: ${payload.file}`);
  return lines.join('\n');
}
