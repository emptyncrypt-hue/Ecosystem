import test from 'node:test';
import assert from 'node:assert/strict';
import { handleTelemetryRequest } from '../services/seo-injector/src/axiom-telemetry.mjs';

const sampleTimestamp = new Date().toISOString();

const env = {
  AXIOM_DOMAIN: 'https://api.axiom.co',
  AXIOM_EVENTS_DATASET: 'dunesub_events',
  AXIOM_QUERY_TOKEN: 'server-only-query-token',
};

function axiomFetch(capture, payload = { matches: [{
  _time: sampleTimestamp,
  service: 'protocolhub', source: 'cloudflare-worker', event: 'health',
  route: '/services', status: 200, duration_ms: 18,
  authorization: 'must-not-be-returned', payment_data: 'must-not-be-returned',
}] }) {
  return async (url, init) => {
    capture.push({ url, init });
    return new Response(JSON.stringify(payload), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
}

test('telemetry snapshot is unavailable until explicit Axiom configuration exists', async () => {
  let called = false;
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/snapshot'),
    {},
    { fetchImpl: async () => { called = true; throw new Error('must not fetch'); } },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    state: 'unconfigured', message: 'Telemetry source is not configured.',
  });
  assert.equal(called, false);
});

test('snapshot queries only the configured dataset and returns an allowlisted projection', async () => {
  const calls = [];
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/snapshot'),
    env,
    { fetchImpl: axiomFetch(calls) },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.state, 'ok');
  assert.equal(body.records.length, 1);
  assert.deepEqual(body.records[0], {
    timestamp: new Date(sampleTimestamp).toISOString(),
    service: 'protocolhub', source: 'cloudflare-worker', event: 'health',
    route: '/services', status: 200, duration_ms: 18,
  });
  assert.equal(JSON.stringify(body).includes('server-only-query-token'), false);
  assert.equal(JSON.stringify(body).includes('must-not-be-returned'), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.axiom.co/v1/datasets/dunesub_events/query');
  assert.equal(calls[0].init.headers.authorization, 'Bearer server-only-query-token');
  assert.match(JSON.parse(calls[0].init.body).apl, /take 100$/);
  assert.match(JSON.parse(calls[0].init.body).apl, /ago\(15m\)/);
});

test('snapshot reports empty source data without inventing measurements', async () => {
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/snapshot'),
    env,
    { fetchImpl: axiomFetch([], { matches: [] }) },
  );
  const body = await response.json();
  assert.equal(body.state, 'empty');
  assert.deepEqual(body.records, []);
  assert.equal(body.latestTimestamp, null);
});

test('query failures return a sanitized error and do not expose upstream details', async () => {
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/snapshot'),
    env,
    { fetchImpl: async () => new Response('private upstream token details', { status: 500 }) },
  );
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.match(body, /temporarily unavailable/);
  assert.equal(body.includes('private upstream'), false);
});

test('SSE stream emits timestamped telemetry and closes when the client cancels', async () => {
  const calls = [];
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/stream'),
    env,
    { fetchImpl: axiomFetch(calls) },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /event: ready/);
  const second = new TextDecoder().decode((await reader.read()).value);
  assert.match(second, /event: telemetry/);
  assert.match(second, /protocolhub/);
  assert.equal(calls.length, 1);
  await reader.cancel();
});

test('invalid dataset names and non-HTTPS Axiom domains fail closed', async () => {
  for (const invalid of [
    { ...env, AXIOM_EVENTS_DATASET: 'events | take 100' },
    { ...env, AXIOM_DOMAIN: 'http://api.axiom.co' },
    { ...env, AXIOM_DOMAIN: 'https://user:pass@api.axiom.co' },
    { ...env, AXIOM_QUERY_TOKEN: ' token-with-whitespace ' },
  ]) {
    const response = await handleTelemetryRequest(
      new Request('https://www.dunesub.de/api/telemetry/snapshot'),
      invalid,
      { fetchImpl: async () => { throw new Error('must not fetch'); } },
    );
    assert.equal(response.status, 503);
  }
});

test('telemetry endpoints reject non-GET methods', async () => {
  const response = await handleTelemetryRequest(
    new Request('https://www.dunesub.de/api/telemetry/snapshot', { method: 'POST' }),
    env,
    { fetchImpl: async () => { throw new Error('must not fetch'); } },
  );
  assert.equal(response.status, 405);
});
