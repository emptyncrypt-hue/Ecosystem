#!/usr/bin/env node
/**
 * Convert a Cloudflare Workers Observability events response into a
 * privacy-minimized, ordered JSONL metrics stream for downstream SEO agents.
 *
 * Input: JSON response from POST /workers/observability/telemetry/query
 * Output: one aggregate record per service, ordered by service name.
 * Raw request headers, IPs, URLs, query strings and payloads are never emitted.
 */
import fs from 'node:fs';

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: node scripts/seo-p99-metrics.mjs <cloudflare-query-response.json>');
  process.exit(2);
}
const response = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const events = response?.result?.events?.events ?? response?.events?.events;
if (!Array.isArray(events)) {
  console.error('Cloudflare response has no events.events array; refusing to emit empty metrics.');
  process.exit(1);
}

const MIN_P99_SAMPLES = Number(process.env.MIN_P99_SAMPLES ?? 1000);
const window = response?.result?.run?.timeframe ?? response?.timeframe ?? {};
const grouped = new Map();

for (const item of events) {
  const worker = item?.$workers ?? {};
  const meta = item?.$metadata ?? {};
  const service = meta.service ?? worker.scriptName;
  const wall = worker.wallTimeMs;
  const cpu = worker.cpuTimeMs;
  const status = worker.event?.response?.status;
  const timestamp = Number(item.timestamp);
  if (typeof service !== 'string' || !service) continue;
  if (!grouped.has(service)) grouped.set(service, []);
  grouped.get(service).push({
    timestamp: Number.isFinite(timestamp) ? timestamp : null,
    wall: Number.isFinite(wall) && wall >= 0 ? wall : null,
    cpu: Number.isFinite(cpu) && cpu >= 0 ? cpu : null,
    status: Number.isInteger(status) ? status : null,
    outcome: typeof worker.outcome === 'string' ? worker.outcome : 'unknown',
    version: typeof worker.scriptVersion?.id === 'string' ? worker.scriptVersion.id : null
  });
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function pearson(pairs) {
  if (pairs.length < 2) return null;
  const xs = pairs.map(x => x[0]), ys = pairs.map(x => x[1]);
  const mx = xs.reduce((a,b)=>a+b,0)/xs.length;
  const my = ys.reduce((a,b)=>a+b,0)/ys.length;
  let numerator=0, dx=0, dy=0;
  for (let i=0;i<xs.length;i++) {
    const x=xs[i]-mx, y=ys[i]-my;
    numerator += x*y; dx += x*x; dy += y*y;
  }
  const denominator = Math.sqrt(dx*dy);
  return denominator === 0 ? null : Number((numerator/denominator).toFixed(6));
}

const records = [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([service, rows], index) => {
  const wall = rows.map(x=>x.wall).filter(Number.isFinite);
  const cpu = rows.map(x=>x.cpu).filter(Number.isFinite);
  const pairs = rows.filter(x=>x.wall !== null && x.cpu !== null).map(x=>[x.cpu,x.wall]);
  const statuses = {};
  for (const row of rows) if (row.status !== null) statuses[row.status] = (statuses[row.status] ?? 0)+1;
  const p99Wall = percentile(wall, .99);
  const p99Cpu = percentile(cpu, .99);
  const sampleCount = pairs.length;
  const valid = sampleCount >= MIN_P99_SAMPLES && p99Wall !== null && p99Cpu !== null;
  const minTs = rows.map(x=>x.timestamp).filter(Number.isFinite);
  const maxTs = minTs;
  return {
    schema: 'dunesub.seo.worker-performance.v1',
    sequence: index + 1,
    service,
    window: { from: window.from ?? (minTs.length ? Math.min(...minTs) : null), to: window.to ?? (maxTs.length ? Math.max(...maxTs) : null) },
    sampleCount,
    metrics: {
      wallTimeMs: { p50: percentile(wall,.50), p95: percentile(wall,.95), p99: p99Wall, max: wall.length ? Math.max(...wall) : null },
      cpuTimeMs: { p50: percentile(cpu,.50), p95: percentile(cpu,.95), p99: p99Cpu, max: cpu.length ? Math.max(...cpu) : null },
      cpuWallPearsonR: pearson(pairs),
      responseStatusCounts: statuses
    },
    validity: {
      p99Valid: valid,
      minimumSamples: MIN_P99_SAMPLES,
      reason: valid ? 'sample threshold met; nearest-rank empirical p99' : 'insufficient paired CPU/wall-time samples for a reliable p99',
      quantileMethod: 'nearest-rank',
      caveat: 'Empirical sample percentile; not a population confidence interval. Cloudflare event query limits/sampling must be included in interpretation.'
    },
    provenance: {
      source: 'cloudflare-workers-observability-events',
      emittedAt: new Date().toISOString(),
      rawRequestDataExcluded: true,
      workerVersions: [...new Set(rows.map(x=>x.version).filter(Boolean))].sort(),
      outcomes: rows.reduce((acc,x)=>(acc[x.outcome]=(acc[x.outcome]??0)+1,acc),{})
    }
  };
});

if (!records.length) {
  console.error('No service records found; refusing to emit a success-shaped empty stream.');
  process.exit(1);
}
for (const record of records) process.stdout.write(JSON.stringify(record) + '\n');
if (records.some(x=>!x.validity.p99Valid)) process.exitCode = 3;
