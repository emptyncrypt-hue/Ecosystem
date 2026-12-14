import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createCollectorHandler, validateConfig, checksumAddress } from '../services/agent-payload-collector/server.mjs';

const config = {
  schemaVersion: 1, policyVersion: '1.5.2', executionMode: 'dryRun', loopbackOnly: true,
  host: '127.0.0.1', port: 8545, upstreamRpc: 'http://127.0.0.1:8546',
  walletAllowlist: ['0x5D57905D2b0d57f70B6dB285C2df0760E9cB9eAf'],
  portfolioRepository: 'plamenrmihaylov-stack/plammih',
  webhook: { enabled: false, inboundPath: '/webhooks/github', secretEnv: 'DUNESUB_WEBHOOK_SECRET', outboundUrlEnv: 'PLAMMIH_WEBHOOK_URL', maxRequestBytes: 65536 },
  allowedMethods: ['eth_chainId', 'eth_getBalance'],
  deniedMethods: ['eth_sendTransaction', 'eth_sendRawTransaction'],
  killswitchActive: true, maxRequestBytes: 65536
};

class Response { constructor(){this.status=0;this.headers={};this.body='';} setHeader(n,v){this.headers[n]=v;} writeHead(s,h){this.status=s;Object.assign(this.headers,h);} end(v=''){this.body=v;} json(){return JSON.parse(this.body);} }
async function send(handler, body) { const req=Readable.from([body ? JSON.stringify(body) : '']); req.method='POST'; req.url='/rpc'; const res=new Response(); await handler(req,res); return res; }

test('collector validates policy 1.5.2 and normalizes wallet addresses', () => {
  assert.equal(validateConfig(config), config);
  assert.equal(checksumAddress(config.walletAllowlist[0]), '0x5d57905d2b0d57f70b6db285c2df0760e9cb9eaf');
});

test('read-only allowlisted JSON-RPC is forwarded', async () => {
  const handler=createCollectorHandler(config, async () => ({ ok: true, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }) }));
  const res=await send(handler,{jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]});
  assert.equal(res.status,200);
  assert.equal(res.json().result,'0x1');
});

test('signing and send methods are denied', async () => {
  const handler=createCollectorHandler(config, async()=>{throw new Error('must not forward');});
  const res=await send(handler,{jsonrpc:'2.0',id:1,method:'eth_sendTransaction',params:[{}]});
  assert.equal(res.status,403);
  assert.equal(res.json().error.code,-32001);
});

test('wallet outside the allowlist is denied', async () => {
  const handler=createCollectorHandler(config, async()=>{throw new Error('must not forward');});
  const res=await send(handler,{jsonrpc:'2.0',id:1,method:'eth_getBalance',params:['0x0000000000000000000000000000000000000001','latest']});
  assert.equal(res.status,403);
  assert.equal(res.json().error.code,-32002);
});
