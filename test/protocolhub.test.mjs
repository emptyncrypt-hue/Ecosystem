import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createProtocolHubHandler } from '../services/protocolhub/server.mjs';

const config = JSON.parse(readFileSync(new URL('../config/protocolhub.json', import.meta.url), 'utf8'));
const schema = {
  type: 'object',
  required: ['deviceId', 'deviceTelemetry'],
  additionalProperties: false,
  properties: {
    deviceId: { type: 'string', minLength: 1, maxLength: 128 },
    deviceTelemetry: {
      type: 'object',
      required: ['osVersion', 'isEncrypted', 'isRooted'],
      additionalProperties: false,
      properties: {
        osVersion: { type: 'string', minLength: 1, maxLength: 64 },
        isEncrypted: { type: 'boolean' },
        isRooted: { type: 'boolean' }
      }
    }
  }
};

class FakeResponse {
  constructor() { this.headers = {}; this.status = null; this.body = ''; }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value; }
  writeHead(status, headers = {}) {
    this.status = status;
    for (const [name, value] of Object.entries(headers)) this.headers[name.toLowerCase()] = value;
  }
  end(body = '') { this.body = body; }
  json() { return JSON.parse(this.body); }
}

async function send(handler, { method = 'POST', url = '/api/v1/evaluate', headers = {}, body = '' } = {}) {
  const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(body)] : []);
  req.method = method;
  req.url = url;
  req.headers = headers;
  const res = new FakeResponse();
  await handler(req, res);
  return res;
}

const validPayload = JSON.stringify({
  deviceId: 'probe-01',
  deviceTelemetry: { osVersion: '14.0', isEncrypted: true, isRooted: false }
});

test('health reports the active kill switch and disabled evaluation', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const response = await send(handler, { method: 'GET', url: '/health' });
  assert.equal(response.status, 200);
  assert.equal(response.json().killswitchActive, true);
  assert.equal(response.json().evaluationEnabled, false);
});

test('valid evaluation payload is schema-checked then blocked by the kill switch', async () => {
  let invoked = false;
  const handler = createProtocolHubHandler({ config, schema, evaluate: async () => { invoked = true; } });
  const response = await send(handler, {
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(validPayload)) },
    body: validPayload
  });
  assert.equal(response.status, 503);
  assert.equal(response.json().error, 'KILL_SWITCH_ACTIVE');
  assert.equal(invoked, false);
});

test('identity registry schema violations are rejected with 422', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const response = await send(handler, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: 'probe-01', deviceTelemetry: { osVersion: '14.0', isEncrypted: 'yes', isRooted: false } })
  });
  assert.equal(response.status, 422);
  assert.equal(response.json().error, 'IDENTITY_REGISTRY_SCHEMA_VALIDATION_FAILED');
});

test('malformed JSON and invalid UTF-8 are rejected', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const malformed = await send(handler, { headers: { 'content-type': 'application/json' }, body: '{broken' });
  assert.equal(malformed.status, 400);
  const invalidUtf8 = await send(handler, { headers: { 'content-type': 'application/json' }, body: Buffer.from([0xc3, 0x28]) });
  assert.equal(invalidUtf8.status, 400);
});

test('declared payloads over 8 MiB are rejected before parsing and recorded without body data', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const response = await send(handler, {
    headers: { 'content-type': 'application/json', 'content-length': '8388609' },
    body: ''
  });
  assert.equal(response.status, 413);
  assert.equal(response.json().limitBytes, 8388608);
  assert.equal(response.body.includes('deviceId'), false);
  const health = await send(handler, { method: 'GET', url: '/health' });
  assert.equal(health.json().oversizedRequestEventsInMemory, 1);
});

test('non-JSON content types and unsupported encodings are rejected', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const contentType = await send(handler, { headers: { 'content-type': 'text/plain' }, body: validPayload });
  assert.equal(contentType.status, 415);
  const encoding = await send(handler, {
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    body: 'compressed'
  });
  assert.equal(encoding.status, 415);
});

test('unsupported JSON Schema keywords fail closed at startup', () => {
  assert.throws(
    () => createProtocolHubHandler({ config, schema: { type: 'object', anyOf: [{ type: 'string' }] } }),
    /Unsupported JSON Schema keyword/
  );
});

test('chunked payloads are capped while streaming without retaining their body', async () => {
  const handler = createProtocolHubHandler({ config, schema });
  const oversized = Buffer.alloc(8_388_609, 0x61);
  const response = await send(handler, {
    headers: { 'content-type': 'application/json' },
    body: oversized
  });
  assert.equal(response.status, 413);
  assert.equal(response.json().limitBytes, 8388608);
  assert.equal(response.body.includes('aaaa'), false);
});
