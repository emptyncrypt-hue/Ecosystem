import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import worker from '../src/index.mjs';

const TOKEN = 'kv-explorer-test-token-' + 'x'.repeat(40);

class MemoryKV {
  constructor(initial = {}) {
    this.values = new Map(Object.entries(initial));
    this.puts = [];
    this.deletes = [];
  }

  async list({ prefix = '', limit = 50, cursor } = {}) {
    const offset = cursor ? Number(cursor) : 0;
    const names = [...this.values.keys()].filter(name => name.startsWith(prefix)).sort();
    const selected = names.slice(offset, offset + limit);
    const next = offset + selected.length;
    return {
      keys: selected.map(name => ({ name })),
      list_complete: next >= names.length,
      ...(next < names.length ? { cursor: String(next) } : {}),
    };
  }

  async get(key, options) {
    if (!this.values.has(key)) return null;
    const value = this.values.get(key);
    const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(value);
    if (options?.type === 'stream') {
      return new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    }
    return value;
  }

  async put(key, value) {
    this.puts.push([key, value]);
    this.values.set(key, value);
  }

  async delete(key) {
    this.deletes.push(key);
    this.values.delete(key);
  }
}

function makeRequest(message, options = {}) {
  return new Request(options.url || 'https://explorer.example/mcp', {
    method: options.method || 'POST',
    headers: {
      authorization: options.authorization ?? `Bearer ${TOKEN}`,
      'content-type': options.contentType ?? 'application/json',
      ...(options.origin ? { origin: options.origin } : {}),
    },
    ...(message === undefined ? {} : { body: JSON.stringify(message) }),
  });
}

function rpc(method, params = {}, id = 1) {
  return { jsonrpc: '2.0', id, method, params };
}

async function call(env, name, args) {
  const response = await worker.fetch(makeRequest(rpc('tools/call', { name, arguments: args })), env);
  return { response, payload: await response.json() };
}

describe('Cloudflare KV Explorer MCP Worker', () => {
  it('requires its dedicated bearer and rejects cross-origin requests', async () => {
    const env = { KV_EXPLORER_TOKEN: TOKEN, OVERRIDES: new MemoryKV() };
    const unauthenticated = await worker.fetch(makeRequest(rpc('tools/list'), { authorization: '' }), env);
    assert.equal(unauthenticated.status, 401);

    const crossOrigin = await worker.fetch(makeRequest(rpc('tools/list'), { origin: 'https://other.example' }), env);
    assert.equal(crossOrigin.status, 403);

    const response = await worker.fetch(makeRequest(rpc('tools/list')), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    const payload = await response.json();
    assert.deepEqual(payload.result.tools.map(tool => tool.name), [
      'kv_list_keys', 'kv_get_value', 'kv_put_override', 'kv_delete_override',
      'pipeline_inspect_bindings', 'pipeline_reconcile_bindings',
      'pipeline_run_e2e', 'pipeline_e2e_canary',
    ]);
  });

  it('lists only key metadata and supports bounded prefix pagination', async () => {
    const kv = new MemoryKV({ 'override:/a': 'A', 'override:/b': 'B', 'asset:image': 'png' });
    const env = { KV_EXPLORER_TOKEN: TOKEN, OVERRIDES: kv };
    const first = await call(env, 'kv_list_keys', { prefix: 'override:', limit: 1 });
    assert.deepEqual(first.payload.result.structuredContent.keys, [{ name: 'override:/a' }]);
    assert.equal(first.payload.result.structuredContent.listComplete, false);

    const second = await call(env, 'kv_list_keys', {
      prefix: 'override:',
      limit: 1,
      cursor: first.payload.result.structuredContent.cursor,
    });
    assert.deepEqual(second.payload.result.structuredContent.keys, [{ name: 'override:/b' }]);
  });

  it('reads UTF-8 values while rejecting binary and oversized values', async () => {
    const kv = new MemoryKV({
      'override:/page': 'hello',
      'asset:image': new Uint8Array([0xff, 0x00]),
      'override:/large': new Uint8Array(512 * 1024 + 1),
    });
    const env = { KV_EXPLORER_TOKEN: TOKEN, OVERRIDES: kv };
    const found = await call(env, 'kv_get_value', { key: 'override:/page' });
    assert.deepEqual(found.payload.result.structuredContent, {
      key: 'override:/page', found: true, value: 'hello',
    });
    const missing = await call(env, 'kv_get_value', { key: 'override:/missing' });
    assert.equal(missing.payload.result.structuredContent.found, false);
    const binary = await call(env, 'kv_get_value', { key: 'asset:image' });
    assert.equal(binary.payload.result.isError, true);
    assert.match(binary.payload.result.content[0].text, /not valid UTF-8/);
    const oversized = await call(env, 'kv_get_value', { key: 'override:/large' });
    assert.equal(oversized.payload.result.isError, true);
    assert.match(oversized.payload.result.content[0].text, /512 KiB/);
  });

  it('requires confirmation and limits mutations to override keys', async () => {
    const kv = new MemoryKV({ 'asset:image': 'preserve' });
    const env = { KV_EXPLORER_TOKEN: TOKEN, OVERRIDES: kv };
    const unconfirmed = await call(env, 'kv_put_override', {
      key: 'override:/page', value: '{"title":"Updated"}', confirm: false,
    });
    assert.equal(unconfirmed.payload.result.isError, true);
    assert.equal(kv.puts.length, 0);

    const assetWrite = await call(env, 'kv_put_override', {
      key: 'asset:image', value: '{"title":"Changed"}', confirm: true,
    });
    assert.equal(assetWrite.payload.result.isError, true);
    assert.equal(kv.values.get('asset:image'), 'preserve');

    const oversizedWrite = await call(env, 'kv_put_override', {
      key: 'override:/large', value: 'x'.repeat(512 * 1024 + 1), confirm: true,
    });
    assert.equal(oversizedWrite.payload.result.isError, true);
    assert.equal(kv.puts.length, 0);

    const invalidOverride = await call(env, 'kv_put_override', {
      key: 'override:/page', value: '{"unexpected":"field"}', confirm: true,
    });
    assert.equal(invalidOverride.payload.result.isError, true);
    assert.equal(kv.puts.length, 0);

    const written = await call(env, 'kv_put_override', {
      key: 'override:/page', value: '{"title":"Updated"}', confirm: true,
    });
    assert.equal(written.payload.result.structuredContent.ok, true);
    assert.equal(kv.values.get('override:/page'), '{"title":"Updated"}');
    const removed = await call(env, 'kv_delete_override', {
      key: 'override:/page', confirm: true,
    });
    assert.equal(removed.payload.result.structuredContent.ok, true);
    assert.equal(kv.values.has('override:/page'), false);
    assert.equal(kv.deletes.length, 1);
  });

  it('rejects invalid limits, arguments, media types, and unknown routes', async () => {
    const env = { KV_EXPLORER_TOKEN: TOKEN, OVERRIDES: new MemoryKV() };
    const invalid = await call(env, 'kv_list_keys', { limit: 101 });
    assert.equal(invalid.payload.result.isError, true);
    assert.match(invalid.payload.result.content[0].text, /1 to 100/);

    const extra = await call(env, 'kv_get_value', { key: 'override:/x', extra: true });
    assert.match(extra.payload.result.content[0].text, /unknown argument/);

    const wrongType = await worker.fetch(makeRequest(rpc('tools/list'), { contentType: 'text/plain' }), env);
    assert.equal(wrongType.status, 415);

    const missing = await worker.fetch(new Request('https://explorer.example/unknown'), env);
    assert.equal(missing.status, 404);
  });
});
