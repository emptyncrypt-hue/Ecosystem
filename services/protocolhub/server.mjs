#!/usr/bin/env node
import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ANNOTATIONS = new Set(['$schema', '$id', '$anchor', 'title', 'description', 'default', 'examples']);
const SUPPORTED_SCHEMA_KEYS = new Set([
  ...ANNOTATIONS, 'type', 'required', 'properties', 'additionalProperties', 'items',
  'enum', 'const', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum',
  'minItems', 'maxItems', 'minProperties', 'maxProperties'
]);

function assertConfig(config) {
  const p = config?.protocolhubConfig;
  if (!p || p.max_http_payload_size !== 8_388_608 ||
      p.payload_size_unit !== 'bytes' ||
      p.transport?.scheme !== 'https' ||
      p.transport?.require_https !== true ||
      p.transport?.allow_plain_http !== false ||
      p.transport?.validate_tls_certificates !== true ||
      p.payload_validation?.validate_json !== true ||
      p.payload_validation?.enforce_identity_registry_schema !== true ||
      p.payload_validation?.reject_oversized_payloads !== true ||
      p.payload_validation?.oversized_response_status !== 413 ||
      p.dead_letter_queue?.bounded !== true ||
      p.dead_letter_queue?.store_oversized_payload_body !== false ||
      p.security?.idempotency_required !== true ||
      p.security?.preserve_killswitch !== true) {
    throw new Error('ProtocolHub security configuration is missing or weaker than the approved baseline.');
  }
  if (config.executionMode !== 'dryRun' || config.homeSafeMode !== true ||
      config.enforcedPosture?.killswitchActive !== true) {
    throw new Error('ProtocolHub startup is blocked: dry-run, home-safe mode, and the kill switch must remain active.');
  }
  return p;
}

function checkSchemaDefinition(schema, at = '$schema') {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error(`Invalid JSON Schema object at ${at}.`);
  }
  for (const [key, value] of Object.entries(schema)) {
    if (!SUPPORTED_SCHEMA_KEYS.has(key)) throw new Error(`Unsupported JSON Schema keyword "${key}" at ${at}; refusing partial validation.`);
    if (key === 'properties') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid properties at ${at}.`);
      for (const [name, child] of Object.entries(value)) checkSchemaDefinition(child, `${at}.properties.${name}`);
    } else if (key === 'items' && typeof value === 'object') {
      checkSchemaDefinition(value, `${at}.items`);
    } else if (key === 'additionalProperties' && typeof value === 'object') {
      checkSchemaDefinition(value, `${at}.additionalProperties`);
    }
  }
}

export function validateAgainstSchema(value, schema, at = '$') {
  const errors = [];
  const fail = message => errors.push(`${at}: ${message}`);
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' :
    Number.isInteger(value) ? 'integer' : typeof value;
  if (types.length && !types.includes(actual) && !(actual === 'integer' && types.includes('number'))) {
    fail(`expected ${types.join(' or ')}, received ${actual}`);
    return errors;
  }
  if (Object.hasOwn(schema, 'const') && !Object.is(value, schema.const)) fail('does not match const');
  if (Array.isArray(schema.enum) && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) fail('is not an allowed enum value');

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) fail('is shorter than minLength');
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) fail('exceeds maxLength');
    if (schema.pattern !== undefined && !(new RegExp(schema.pattern, 'u')).test(value)) fail('does not match pattern');
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail('is below minimum');
    if (schema.maximum !== undefined && value > schema.maximum) fail('exceeds maximum');
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail('has too few items');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail('has too many items');
    if (schema.items && typeof schema.items === 'object') {
      value.forEach((item, index) => errors.push(...validateAgainstSchema(item, schema.items, `${at}[${index}]`)));
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) fail('has too few properties');
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) fail('has too many properties');
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) errors.push(`${at}: missing required property "${name}"`);
    }
    const properties = schema.properties ?? {};
    for (const [name, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, name)) {
        errors.push(...validateAgainstSchema(child, properties[name], `${at}.${name}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${at}: unexpected property "${name}"`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validateAgainstSchema(child, schema.additionalProperties, `${at}.${name}`));
      }
    }
  }
  return errors;
}

function json(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) {
        chunks.push(chunk);
      }
    });
    req.once('end', () => resolve(tooLarge
      ? { tooLarge: true, bytes }
      : { tooLarge: false, bytes, body: Buffer.concat(chunks, bytes) }));
    req.once('error', reject);
    req.once('aborted', () => reject(new Error('Request body was aborted.')));
  });
}

export function createProtocolHubHandler({ config, schema, idempotencyStore, evaluate }) {
  const policy = assertConfig(config);
  checkSchemaDefinition(schema);
  const maxBytes = policy.max_http_payload_size;
  const oversizeEvents = [];
  const maxOversizeEvents = 100;

  function recordOversize(req, bytes) {
    oversizeEvents.push({ at: new Date().toISOString(), requestId: req.headers['x-request-id']?.slice(0, 128) || randomUUID(), bytes });
    if (oversizeEvents.length > maxOversizeEvents) oversizeEvents.shift();
  }

  return async function protocolHubHandler(req, res) {
    const requestId = req.headers['x-request-id']?.slice(0, 128) || randomUUID();
    res.setHeader?.('x-request-id', requestId);

    if (req.url === '/health' && req.method === 'GET') {
      return json(res, 200, {
        status: 'ok',
        service: 'ProtocolHub',
        executionMode: config.executionMode,
        evaluationEnabled: !config.enforcedPosture.killswitchActive && typeof evaluate === 'function',
        killswitchActive: config.enforcedPosture.killswitchActive,
        oversizedRequestEventsInMemory: oversizeEvents.length
      });
    }
    if (req.url !== '/api/v1/evaluate') return json(res, 404, { error: 'NOT_FOUND', requestId });
    if (req.method !== 'POST') return json(res, 405, { error: 'METHOD_NOT_ALLOWED', requestId }, { allow: 'POST' });
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
      req.resume?.();
      return json(res, 415, { error: 'UNSUPPORTED_CONTENT_ENCODING', requestId }, { connection: 'close' });
    }
    const contentType = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      req.resume?.();
      return json(res, 415, { error: 'CONTENT_TYPE_MUST_BE_APPLICATION_JSON', requestId });
    }
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      recordOversize(req, declaredLength);
      req.resume?.();
      return json(res, 413, { error: 'PAYLOAD_TOO_LARGE', limitBytes: maxBytes, requestId }, { connection: 'close' });
    }

    let incoming;
    try {
      incoming = await readBoundedBody(req, maxBytes);
    } catch {
      return json(res, 400, { error: 'REQUEST_BODY_ABORTED', requestId });
    }
    if (incoming.tooLarge) {
      recordOversize(req, incoming.bytes);
      return json(res, 413, { error: 'PAYLOAD_TOO_LARGE', limitBytes: maxBytes, requestId }, { connection: 'close' });
    }

    let payload;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(incoming.body);
      payload = JSON.parse(text);
    } catch {
      return json(res, 400, { error: 'INVALID_JSON', requestId });
    }
    const validationErrors = validateAgainstSchema(payload, schema);
    if (validationErrors.length) {
      return json(res, 422, { error: 'IDENTITY_REGISTRY_SCHEMA_VALIDATION_FAILED', requestId, details: validationErrors.slice(0, 20) });
    }

    if (config.enforcedPosture.killswitchActive) {
      return json(res, 503, { error: 'KILL_SWITCH_ACTIVE', evaluationEnabled: false, requestId }, { 'retry-after': '300' });
    }
    if (typeof evaluate !== 'function') {
      return json(res, 503, { error: 'EVALUATION_HANDLER_NOT_CONFIGURED', requestId });
    }
    if (policy.security.idempotency_required) {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
        return json(res, 400, { error: 'VALID_IDEMPOTENCY_KEY_REQUIRED', requestId });
      }
      if (!idempotencyStore || typeof idempotencyStore.claim !== 'function' || typeof idempotencyStore.complete !== 'function') {
        return json(res, 503, { error: 'IDEMPOTENCY_STORE_UNAVAILABLE', requestId });
      }
      const fingerprint = createHash('sha256').update(incoming.body).digest('hex');
      let claim;
      try {
        claim = await idempotencyStore.claim(key, fingerprint);
      } catch {
        return json(res, 503, { error: 'IDEMPOTENCY_STORE_UNAVAILABLE', requestId });
      }
      if (claim?.status === 'replay') return json(res, claim.response.status, claim.response.body);
      if (claim?.status === 'conflict') return json(res, 409, { error: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD', requestId });
      if (claim?.status !== 'new') return json(res, 503, { error: 'IDEMPOTENCY_CLAIM_NOT_CONFIRMED', requestId });
      try {
        const result = await evaluate(payload);
        const response = { status: 200, body: result ?? { accepted: true } };
        await idempotencyStore.complete(key, fingerprint, response);
        return json(res, response.status, response.body);
      } catch {
        await idempotencyStore.release?.(key, fingerprint).catch?.(() => {});
        return json(res, 500, { error: 'EVALUATION_FAILED', requestId });
      }
    }
    try {
      return json(res, 200, await evaluate(payload));
    } catch {
      return json(res, 500, { error: 'EVALUATION_FAILED', requestId });
    }
  };
}

async function main() {
  const configPath = process.env.PROTOCOLHUB_CONFIG ?? path.join(ROOT, 'config/protocolhub.json');
  const schemaPath = process.env.PROTOCOLHUB_IDENTITY_SCHEMA_FILE;
  const certPath = process.env.PROTOCOLHUB_TLS_CERT_FILE;
  const keyPath = process.env.PROTOCOLHUB_TLS_KEY_FILE;
  if (!schemaPath || !certPath || !keyPath) {
    throw new Error('Set PROTOCOLHUB_IDENTITY_SCHEMA_FILE, PROTOCOLHUB_TLS_CERT_FILE, and PROTOCOLHUB_TLS_KEY_FILE. Startup fails closed without all three.');
  }
  const [configText, schemaText, cert, key] = await Promise.all([
    readFile(configPath, 'utf8'), readFile(schemaPath, 'utf8'), readFile(certPath), readFile(keyPath)
  ]);
  const config = JSON.parse(configText);
  const schema = JSON.parse(schemaText);
  const handler = createProtocolHubHandler({ config, schema });
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
  const server = createServer({ cert, key, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, (req, res) => {
    handler(req, res).catch(() => json(res, 500, { error: 'INTERNAL_ERROR' }));
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  server.listen(port, process.env.HOST ?? '0.0.0.0', () => {
    process.stdout.write(JSON.stringify({ event: 'protocolhub_listening', host: process.env.HOST ?? '0.0.0.0', port, tls: 'TLSv1.3', maxPayloadBytes: config.protocolhubConfig.max_http_payload_size, killswitchActive: config.enforcedPosture.killswitchActive }) + '\n');
  });
  const stop = signal => {
    process.stdout.write(JSON.stringify({ event: 'protocolhub_shutdown', signal }) + '\n');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`ProtocolHub startup blocked: ${error.message}\n`);
    process.exitCode = 1;
  });
}
