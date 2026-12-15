import {
  PipelineError,
  exerciseKvBinding,
  inspectBindings,
  reconcileBindings,
} from './cloudflare-pipeline.mjs';

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_VALUE_BYTES = 512 * 1024;
const MAX_KEY_BYTES = 512;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 2048;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class ToolError extends Error {}

const TOOLS = [
  {
    name: 'kv_list_keys',
    description: 'List keys in the shared SEO overrides KV namespace. Use prefix and cursor to browse pages; values are not included.',
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: 'Optional key prefix.' },
        cursor: { type: 'string', description: 'Opaque cursor returned by a previous page.' },
        limit: { type: 'integer', description: 'Page size from 1 to 100; defaults to 50.' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: listKeys,
  },
  {
    name: 'kv_get_value',
    description: 'Read one UTF-8 text value from the shared SEO overrides KV namespace. Binary or values over 512 KiB are rejected.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: 'Exact KV key.' } },
      required: ['key'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: getValue,
  },
  {
    name: 'kv_put_override',
    description: 'Write a JSON object containing title and/or description string fields to an override: key. This changes shared live SEO data and bypasses the SEO proposal journal. First inspect the key, then call with confirm=true only after the user approves the exact key and value.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key beginning with override:.' },
        value: { type: 'string', description: 'UTF-8 text value, at most 512 KiB.' },
        confirm: { type: 'boolean', description: 'Must be true to perform the write after user confirmation.' },
      },
      required: ['key', 'value', 'confirm'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    handler: putOverride,
  },
  {
    name: 'kv_delete_override',
    description: 'Delete an override: key from shared live SEO override data. This bypasses the SEO proposal journal. First inspect the key, then call with confirm=true only after the user approves deleting that exact key.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key beginning with override:.' },
        confirm: { type: 'boolean', description: 'Must be true to perform the deletion after user confirmation.' },
      },
      required: ['key', 'confirm'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    handler: deleteOverride,
  },
  {
    name: 'pipeline_inspect_bindings',
    description: 'Inspect the deployed dunesub-kv-explorer Worker version and compare its OVERRIDES binding with the configured shared SEO namespace. This only reads Cloudflare settings.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    handler: env => inspectBindings(env),
  },
  {
    name: 'pipeline_reconcile_bindings',
    description: 'Autonomously reconcile only the Explorer Worker OVERRIDES binding to the existing configured SEO KV namespace, preserving every other binding via version inheritance. This creates and deploys a Worker version; it never creates or deletes resources.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    handler: env => reconcileBindings(env),
  },
  {
    name: 'pipeline_run_e2e',
    description: 'Run the full Explorer pipeline: reconcile the deployed OVERRIDES binding, verify the live Worker version, then write/read/delete a uniquely named temporary KV canary with a five-minute expiry fallback.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    handler: (env, _args, request) => runPipelineE2e(env, request),
  },
  {
    name: 'pipeline_e2e_canary',
    description: 'Verify the active binding and perform one automatically cleaned temporary KV write/read/delete. The pipeline uses this after a binding deployment.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    handler: async env => {
      const state = await inspectBindings(env);
      if (state.status !== 'ready') {
        throw new PipelineError('PIPELINE_BINDING_NOT_READY: the deployed Worker binding has not propagated yet.');
      }
      return exerciseKvBinding(env);
    },
  },
];

function privateResponse(body, status = 200, contentType = 'application/json; charset=utf-8') {
  return new Response(body, {
    status,
    headers: {
      'content-type': contentType,
      'cache-control': 'private, no-store',
      pragma: 'no-cache',
      vary: 'Authorization',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow, noarchive',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

function jsonResponse(data, status = 200) {
  return privateResponse(JSON.stringify(data), status);
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function constantEqual(left, right) {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}

async function authorized(request, env) {
  const match = request.headers.get('authorization')?.match(/^Bearer[ \t]+([^\s]+)$/i);
  const expected = env.KV_EXPLORER_TOKEN;
  if (!match || typeof expected !== 'string' || expected.length < 32) return false;
  return constantEqual(match[1], expected);
}

async function readJson(request) {
  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'application/json required');
  }
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_REQUEST_BYTES)) {
    throw new RequestError(Number(declared) > MAX_REQUEST_BYTES ? 413 : 400, 'invalid or oversized request body');
  }
  if (!request.body) throw new RequestError(400, 'request body required');
  const reader = request.body.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 5_000);
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (timedOut) throw new RequestError(408, 'request body timeout');
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_REQUEST_BYTES) throw new RequestError(413, 'request body too large');
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return JSON.parse(decoder.decode(bytes));
    } catch {
      throw new RequestError(400, 'invalid JSON body');
    }
  } finally {
    clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      // The timeout path may already have cancelled the reader.
    }
  }
}

function validEnvelope(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !message.method) return false;
  if (Object.hasOwn(message, 'id') &&
      (message.id === null || !(typeof message.id === 'string' ||
        (typeof message.id === 'number' && Number.isFinite(message.id))))) return false;
  return message.params === undefined ||
    (message.params !== null && typeof message.params === 'object' && !Array.isArray(message.params));
}

function validateArguments(tool, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'arguments must be an object';
  const properties = tool.inputSchema.properties;
  for (const required of tool.inputSchema.required || []) {
    if (!Object.hasOwn(value, required)) return `missing required argument: ${required}`;
  }
  for (const [key, actual] of Object.entries(value)) {
    if (!Object.hasOwn(properties, key)) return `unknown argument: ${key}`;
    const schema = properties[key];
    const valid = schema.type === 'string' ? typeof actual === 'string'
      : schema.type === 'integer' ? typeof actual === 'number' && Number.isSafeInteger(actual)
      : schema.type === 'boolean' ? typeof actual === 'boolean'
      : true;
    if (!valid) return `invalid type for argument: ${key}`;
  }
  return null;
}

function validateKey(key) {
  if (typeof key !== 'string' || !key || key.includes('\0') || encoder.encode(key).byteLength > MAX_KEY_BYTES) {
    throw new ToolError('key must be a non-empty UTF-8 string of at most 512 bytes');
  }
}

function validateOverrideMutation(key, confirm) {
  validateKey(key);
  if (!key.startsWith('override:')) throw new ToolError('writes and deletes are limited to keys beginning with override:');
  if (confirm !== true) throw new ToolError('confirmation required: inspect the exact key and obtain user approval before setting confirm=true');
}

async function listKeys(env, args) {
  const prefix = args.prefix ?? '';
  if (encoder.encode(prefix).byteLength > MAX_KEY_BYTES || prefix.includes('\0')) {
    throw new ToolError('prefix must be at most 512 UTF-8 bytes and contain no NUL');
  }
  const limit = args.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new ToolError('limit must be an integer from 1 to 100');
  }
  if (args.cursor !== undefined && (!args.cursor || args.cursor.length > MAX_CURSOR_LENGTH)) {
    throw new ToolError('cursor must be a non-empty string of at most 2048 characters');
  }
  const result = await env.OVERRIDES.list({
    prefix,
    limit,
    ...(args.cursor ? { cursor: args.cursor } : {}),
  });
  return {
    keys: result.keys.map(({ name, expiration, metadata }) => ({
      name,
      ...(expiration !== undefined ? { expiration } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    })),
    listComplete: result.list_complete,
    ...(result.cursor ? { cursor: result.cursor } : {}),
  };
}

async function getValue(env, args) {
  validateKey(args.key);
  const stream = await env.OVERRIDES.get(args.key, { type: 'stream' });
  if (!stream) return { key: args.key, found: false, value: null };
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_VALUE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new ToolError('value exceeds the 512 KiB text-view limit');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may have been cancelled after reaching the size limit.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { key: args.key, found: true, value: decoder.decode(bytes) };
  } catch {
    throw new ToolError('value is not valid UTF-8 text');
  }
}

async function putOverride(env, args) {
  validateOverrideMutation(args.key, args.confirm);
  if (typeof args.value !== 'string') throw new ToolError('value must be a string');
  const valueBytes = encoder.encode(args.value).byteLength;
  if (valueBytes > MAX_VALUE_BYTES) throw new ToolError('value exceeds the 512 KiB limit');
  let override;
  try {
    override = JSON.parse(args.value);
  } catch {
    throw new ToolError('value must be a JSON object containing title and/or description strings');
  }
  if (!override || typeof override !== 'object' || Array.isArray(override) ||
      Object.keys(override).length === 0 ||
      Object.entries(override).some(([field, value]) =>
        !['title', 'description'].includes(field) || typeof value !== 'string' || value === '')) {
    throw new ToolError('value must contain only non-empty title and/or description strings');
  }
  await env.OVERRIDES.put(args.key, args.value);
  console.log(JSON.stringify({ event: 'kv_explorer_override_written', key: args.key, bytes: valueBytes }));
  return { ok: true, key: args.key, bytes: valueBytes };
}

async function deleteOverride(env, args) {
  validateOverrideMutation(args.key, args.confirm);
  await env.OVERRIDES.delete(args.key);
  console.log(JSON.stringify({ event: 'kv_explorer_override_deleted', key: args.key }));
  return { ok: true, key: args.key };
}

async function runPipelineE2e(env, request) {
  const origin = new URL(request.url);
  if (origin.protocol !== 'https:' ||
      !/^dunesub-kv-explorer\.[a-z0-9-]+\.workers\.dev$/.test(origin.hostname) ||
      origin.username || origin.password || origin.port) {
    throw new PipelineError('Autonomous pipeline execution is allowed only on the Explorer workers.dev hostname.');
  }
  const token = env.KV_EXPLORER_TOKEN;
  if (typeof token !== 'string' || token.length < 32) {
    throw new PipelineError('The Explorer bearer token is not configured for the post-deployment check.');
  }
  const bindings = await reconcileBindings(env);
  if (bindings.changed) await new Promise(resolve => setTimeout(resolve, 1_000));

  for (let attempt = 0; attempt < 4; attempt++) {
    let response;
    try {
      response = await fetch(`${origin.origin}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'pipeline_e2e_canary', arguments: {} },
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new PipelineError('Post-deployment Explorer check failed to reach the Worker.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PipelineError(`Post-deployment Explorer check failed (HTTP ${response.status}).`);
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new PipelineError('Post-deployment Explorer check returned invalid JSON.');
    }
    const result = payload?.result;
    if (result?.isError && result.content?.[0]?.text?.startsWith('PIPELINE_BINDING_NOT_READY:') && attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, 1_000));
      continue;
    }
    if (result?.isError || !result?.structuredContent?.passed) {
      throw new PipelineError('Post-deployment KV canary failed; inspect Worker logs and the reported binding state.');
    }
    return { status: 'passed', bindings, kv: result.structuredContent };
  }
  throw new PipelineError('Post-deployment Worker binding did not become ready after four checks.');
}

function rpcResult(id, result) {
  return jsonResponse({ jsonrpc: '2.0', id, result });
}

function rpcError(id, code, message) {
  return jsonResponse({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMcp(request, env) {
  if (request.headers.has('origin') && request.headers.get('origin') !== new URL(request.url).origin) {
    return jsonResponse({ error: 'forbidden origin' }, 403);
  }
  let message;
  try {
    message = await readJson(request);
  } catch (error) {
    return jsonResponse({ error: error.message }, error instanceof RequestError ? error.status : 400);
  }
  if (!validEnvelope(message)) return jsonResponse({ error: 'invalid JSON-RPC request' }, 400);
  if (!Object.hasOwn(message, 'id')) return privateResponse('', 202);

  if (message.method === 'initialize') {
    return rpcResult(message.id, {
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'cloudflare-kv-explorer', version: '1.0.0' },
    });
  }
  if (message.method === 'ping') return rpcResult(message.id, {});
  if (message.method === 'tools/list') {
    return rpcResult(message.id, {
      tools: TOOLS.map(({ handler: _handler, ...tool }) => tool),
    });
  }
  if (message.method !== 'tools/call') return rpcError(message.id, -32601, 'method not found');

  const params = message.params || {};
  const tool = TOOLS.find(candidate => candidate.name === params.name);
  if (!tool) return rpcError(message.id, -32602, 'unknown tool');
  const invalid = validateArguments(tool, params.arguments ?? {});
  if (invalid) {
    return rpcResult(message.id, {
      isError: true,
      content: [{ type: 'text', text: invalid }],
    });
  }
  try {
    const structuredContent = await tool.handler(env, params.arguments ?? {}, request);
    return rpcResult(message.id, {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
      isError: false,
    });
  } catch (error) {
    if (error instanceof ToolError || error instanceof PipelineError) {
      return rpcResult(message.id, {
        content: [{ type: 'text', text: error.message }],
        isError: true,
      });
    }
    console.error(JSON.stringify({
      event: 'kv_explorer_tool_error',
      tool: tool.name,
      error: error instanceof Error ? error.message : 'unknown error',
    }));
    return rpcResult(message.id, {
      content: [{ type: 'text', text: 'KV operation failed; check Worker logs for details.' }],
      isError: true,
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ status: 'ok' });
    }
    if (url.pathname !== '/mcp') return jsonResponse({ error: 'not found' }, 404);
    if (!await authorized(request, env)) return jsonResponse({ error: 'unauthorized' }, 401);
    if (request.method !== 'POST') {
      return privateResponse(JSON.stringify({ error: 'method not allowed' }), 405, 'application/json; charset=utf-8');
    }
    return handleMcp(request, env);
  },
};
