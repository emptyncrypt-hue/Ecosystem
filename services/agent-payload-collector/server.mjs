#!/usr/bin/env node
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { deliverWebhook, validatePortfolioEvent, verifyWebhook, PORTFOLIO_REPOSITORY } from './webhook.mjs';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function validateConfig(config) {
  if (config?.schemaVersion !== 1 || config.policyVersion !== '1.5.2') throw new Error('Unsupported collector policy');
  if (config.executionMode !== 'dryRun' || config.loopbackOnly !== true || config.host !== '127.0.0.1') throw new Error('Collector must remain loopback dry-run');
  if (config.killswitchActive !== true) throw new Error('Collector kill switch must be active');
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Invalid collector port');
  if (!ADDRESS.test(config.walletAllowlist?.[0] ?? '')) throw new Error('Invalid wallet address');
  if (!Array.isArray(config.allowedMethods) || !Array.isArray(config.deniedMethods)) throw new Error('Invalid method policy');
  if (config.portfolioRepository !== PORTFOLIO_REPOSITORY) throw new Error('Portfolio repository mismatch');
  if (!config.webhook || typeof config.webhook !== 'object' || typeof config.webhook.secretEnv !== 'string' || typeof config.webhook.outboundUrlEnv !== 'string') throw new Error('Invalid webhook configuration');
  return config;
}

export function checksumAddress(address) {
  if (!ADDRESS.test(address)) throw new Error('Invalid Ethereum address');
  return address.toLowerCase().startsWith('0x') ? '0x' + address.slice(2).toLowerCase() : address.toLowerCase();
}

export function createCollectorHandler(config, fetchImpl = globalThis.fetch) {
  validateConfig(config);
  const allowed = new Set(config.allowedMethods);
  const denied = new Set(config.deniedMethods);
  const wallets = new Set(config.walletAllowlist.map(checksumAddress));

  return async function handler(req, res) {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', policyVersion: config.policyVersion, executionMode: config.executionMode, killswitchActive: true, signingEnabled: false }));
      return;
    }
    if (req.url === '/health/webhook' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', enabled: config.webhook?.enabled === true, repository: config.portfolioRepository ?? PORTFOLIO_REPOSITORY }));
      return;
    }
    if (req.url !== '/rpc' || req.method !== 'POST') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' }, id: null }));
      return;
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > config.maxRequestBytes) {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Payload too large' }, id: null }));
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    let payload;
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
      return;
    }
    if (payload?.jsonrpc !== '2.0' || typeof payload.method !== 'string') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid JSON-RPC request' }, id: payload?.id ?? null }));
      return;
    }
    if (denied.has(payload.method) || !allowed.has(payload.method)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Method denied by policy' }, id: payload.id ?? null }));
      return;
    }
    const addressParam = Array.isArray(payload.params) ? payload.params.find((value) => typeof value === 'string' && ADDRESS.test(value)) : null;
    if (addressParam && !wallets.has(checksumAddress(addressParam))) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32002, message: 'Wallet not in allowlist' }, id: payload.id ?? null }));
      return;
    }
    try {
      const upstream = await fetchImpl(config.upstreamRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await upstream.text();
      res.writeHead(upstream.ok ? 200 : 502, { 'content-type': 'application/json' });
      res.end(upstream.ok ? body : JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'Anvil upstream unavailable' }, id: payload.id ?? null }));
    } catch {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'Anvil upstream unavailable' }, id: payload.id ?? null }));
    }
    if (req.url === config.webhook?.inboundPath && req.method === 'POST') {
      if (config.webhook.enabled !== true) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'WEBHOOKS_DISABLED' }));
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > (config.webhook.maxRequestBytes ?? config.maxRequestBytes)) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'PAYLOAD_TOO_LARGE' }));
          return;
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks, bytes);
      const secret = process.env[config.webhook.secretEnv];
      const signature = req.headers['x-hub-signature-256'];
      if (!verifyWebhook(body, signature, secret)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_WEBHOOK_SIGNATURE' }));
        return;
      }
      let event;
      try { event = JSON.parse(body.toString('utf8')); } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_JSON' }));
        return;
      }
      try { validatePortfolioEvent({ ...event, eventType: req.headers['x-github-event'] }); } catch (error) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_PORTFOLIO_EVENT' }));
        return;
      }
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: true, repository: config.portfolioRepository ?? PORTFOLIO_REPOSITORY }));
      return;
    }
    if (req.url === '/webhooks/deliver' && req.method === 'POST') {
      if (config.webhook?.enabled !== true) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'WEBHOOKS_DISABLED' }));
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > (config.webhook.maxRequestBytes ?? config.maxRequestBytes)) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'PAYLOAD_TOO_LARGE' }));
          return;
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      let event;
      try { event = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INVALID_JSON' }));
        return;
      }
      if (typeof event.eventType !== 'string') {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'EVENT_TYPE_REQUIRED' }));
        return;
      }
      try {
        const secret = process.env[config.webhook.secretEnv];
        const url = process.env[config.webhook.outboundUrlEnv];
        const result = await deliverWebhook({ url, secret, eventType: event.eventType, event });
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'WEBHOOK_DELIVERY_FAILED' }));
      }
      return;
    }
  };
}

async function main() {
  const configPath = process.env.AGENT_PAYLOAD_COLLECTOR_CONFIG ?? new URL('../../config/agent-payload-collector.json', import.meta.url);
  const config = validateConfig(JSON.parse(await readFile(configPath, 'utf8')));
  const server = http.createServer(createCollectorHandler(config));
  server.listen(config.port, config.host, () => console.log(JSON.stringify({ event: 'agent_payload_collector_listening', host: config.host, port: config.port, policyVersion: config.policyVersion })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exit(1); });
