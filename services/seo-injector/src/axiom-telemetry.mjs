const MAX_RESPONSE_BYTES = 1_048_576;
const QUERY_TIMEOUT_MS = 8_000;
const STREAM_INTERVAL_MS = 15_000;
const STREAM_LIFETIME_MS = 50_000;
const MAX_RECORDS = 100;
const DATASET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

function configuration(env) {
  const domain = env.AXIOM_DOMAIN || 'https://api.axiom.co';
  let parsed;
  try { parsed = new URL(domain); } catch { return null; }
  const token = env.AXIOM_QUERY_TOKEN;
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname !== '/' || typeof token !== 'string' || !token.trim() || token.trim() !== token || /[\r\n]/.test(token) ||
      typeof env.AXIOM_EVENTS_DATASET !== 'string' || !DATASET_PATTERN.test(env.AXIOM_EVENTS_DATASET)) return null;
  return { domain: parsed.origin, token, dataset: env.AXIOM_EVENTS_DATASET };
}

function safeText(value, max = 160) {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function normalizeRecords(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_RECORDS).flatMap(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
    const rawTime = row._time ?? row.time ?? row.timestamp;
    const timestamp = typeof rawTime === 'string' ? rawTime : '';
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return [];
    const record = { timestamp: new Date(timestamp).toISOString() };
    for (const key of ['service', 'environment', 'source', 'event', 'route']) {
      const value = safeText(row[key]);
      if (value !== undefined) record[key] = value;
    }
    for (const key of ['status', 'duration_ms']) {
      const value = row[key];
      if (typeof value === 'number' && Number.isFinite(value)) record[key] = value;
    }
    return [record];
  });
}

async function readJsonBounded(response) {
  if (!response.body) throw new Error('missing response body');
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new Error('response too large');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) { complete = true; break; }
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('response too large');
      chunks.push(value);
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* response stream already closed */ }
  }
  return JSON.parse(new TextDecoder().decode(BufferlessConcat(chunks, size)));
}

function BufferlessConcat(chunks, size) {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function queryAxiom(config, fetchImpl, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, QUERY_TIMEOUT_MS);
  try {
    const apl = `['${config.dataset}'] | where _time > ago(15m) | sort by _time desc | take ${MAX_RECORDS}`;
    const response = await fetchImpl(`${config.domain}/v1/datasets/${encodeURIComponent(config.dataset)}/query`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ apl }),
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('query failed');
    const payload = await readJsonBounded(response);
    return normalizeRecords(payload?.matches ?? payload?.rows ?? payload?.data);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function snapshot(records) {
  const latest = records.reduce((value, row) => Math.max(value, Date.parse(row.timestamp)), 0);
  const ageMs = latest ? Math.max(0, Date.now() - latest) : null;
  return {
    state: records.length === 0 ? 'empty' : ageMs > 120_000 ? 'stale' : 'ok',
    records,
    latestTimestamp: latest ? new Date(latest).toISOString() : null,
    ageMs,
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function handleTelemetryRequest(request, env, { fetchImpl = fetch } = {}) {
  const url = new URL(request.url);
  if (!['/api/telemetry/stream', '/api/telemetry/snapshot'].includes(url.pathname)) return null;
  if (request.method !== 'GET') return json({ state: 'method_not_allowed' }, 405);
  const config = configuration(env);
  if (!config) return json({ state: 'unconfigured', message: 'Telemetry source is not configured.' }, 503);

  if (url.pathname === '/api/telemetry/snapshot') {
    try {
      return json(snapshot(await queryAxiom(config, fetchImpl, request.signal)));
    } catch {
      return json({ state: 'error', message: 'Telemetry source is temporarily unavailable.', records: [] }, 502);
    }
  }

  let stopped = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (event, data) => {
        if (stopped) return;
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
        catch { stopped = true; }
      };
      const run = async () => {
        const deadline = Date.now() + STREAM_LIFETIME_MS;
        send('ready', { state: 'connecting', retryMs: STREAM_INTERVAL_MS });
        while (!stopped && !request.signal.aborted && Date.now() < deadline) {
          try {
            const records = await queryAxiom(config, fetchImpl, request.signal);
            send('telemetry', snapshot(records));
          } catch {
            if (!request.signal.aborted) send('telemetry', {
              state: 'error', message: 'Telemetry source is temporarily unavailable.', records: [],
            });
          }
          if (stopped || request.signal.aborted || Date.now() >= deadline) break;
          await new Promise(resolve => setTimeout(resolve, STREAM_INTERVAL_MS));
        }
        if (!stopped) {
          stopped = true;
          try { controller.close(); } catch { /* client disconnected */ }
        }
      };
      void run();
      request.signal.addEventListener('abort', () => {
        stopped = true;
        try { controller.close(); } catch { /* already closed */ }
      }, { once: true });
    },
    cancel() { stopped = true; },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    },
  });
}
