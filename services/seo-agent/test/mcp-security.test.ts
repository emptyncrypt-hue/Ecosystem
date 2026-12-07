import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const MCP_TOKEN = 'mcp-only-test-token-' + 'x'.repeat(40);
const REST_TOKEN = 'rest-only-test-token-' + 'y'.repeat(40);
const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;

function env(overrides: Record<string, unknown> = {}): Env {
  return { AGENT_TOKEN: REST_TOKEN, MCP_AGENT_TOKEN: MCP_TOKEN, SITE_URL: 'https://public.example', ...overrides } as unknown as Env;
}

function request(body: string, headers: Record<string, string> = {}, url = 'https://worker.example/mcp'): Request {
  return new Request(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${MCP_TOKEN}`, 'content-type': 'application/json', accept: 'application/json', ...headers },
    body,
  });
}

const rpc = (method: string, params: unknown = {}, id: number | string = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params });

describe('MCP authentication and transport hardening', () => {
  it('accepts the dedicated MCP token for protocol discovery', async () => {
    const response = await worker.fetch(request(rpc('tools/list')), env(), ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as { result: { tools: unknown[] } };
    expect(payload.result.tools.length).toBe(18);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('does not accept the REST AGENT_TOKEN on the MCP route', async () => {
    const response = await worker.fetch(request(rpc('tools/list'), { authorization: `Bearer ${REST_TOKEN}` }), env(), ctx);
    expect(response.status).toBe(401);
  });

  it('fails closed when the dedicated MCP token is not configured', async () => {
    const response = await worker.fetch(request(rpc('tools/list')), env({ MCP_AGENT_TOKEN: undefined }), ctx);
    expect(response.status).toBe(401);
  });

  it('fails closed if the MCP and REST tokens are configured identically', async () => {
    const response = await worker.fetch(request(rpc('tools/list'), { authorization: `Bearer ${REST_TOKEN}` }), env({ MCP_AGENT_TOKEN: REST_TOKEN }), ctx);
    expect(response.status).toBe(401);
  });

  it('rejects a cross-origin request even when its host matches', async () => {
    const response = await worker.fetch(request(rpc('tools/list'), { origin: 'http://worker.example' }), env(), ctx);
    expect(response.status).toBe(403);
  });

  it('requires application/json', async () => {
    const response = await worker.fetch(request('{}', { 'content-type': 'text/plain' }), env(), ctx);
    expect(response.status).toBe(415);
  });

  it('rejects oversized declared request bodies before parsing', async () => {
    const response = await worker.fetch(request('{}', { 'content-length': String(64 * 1024 + 1) }), env(), ctx);
    expect(response.status).toBe(413);
  });

  it('rejects malformed JSON-RPC envelopes', async () => {
    const response = await worker.fetch(request(JSON.stringify({ id: 1, method: 'tools/list' })), env(), ctx);
    expect(response.status).toBe(400);
  });

  it('rejects invalid tool argument types before invoking the tool handler', async () => {
    const response = await worker.fetch(request(rpc('tools/call', { name: 'approve_proposal', arguments: { id: '7' } })), env(), ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as { error?: { message: string } };
    expect(payload.error?.message).toContain('invalid type for argument: id');
  });

  it('rejects unknown tool arguments instead of silently ignoring them', async () => {
    const response = await worker.fetch(request(rpc('tools/call', { name: 'seo_status', arguments: { unexpected: true } })), env(), ctx);
    expect(response.status).toBe(200);
    const payload = await response.json() as { error?: { message: string } };
    expect(payload.error?.message).toContain('unknown argument');
  });
});
