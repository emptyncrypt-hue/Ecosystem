#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CloudflareClient, runWrangler, withSecretsFile } from './seo-agent.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_KV_ID = '00000000000000000000000000000000';
const HEX_ID = /^[a-f0-9]{32}$/i;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const WORKER_NAME = 'dunesub-kv-explorer';
const EXPLORER_CONFIG = join(ROOT, 'services/kv-explorer/wrangler.jsonc');

async function readSourceConfig(rootDir) {
  let source;
  let seo;
  try {
    const [sourceText, seoText] = await Promise.all([
      readFile(join(rootDir, 'config/seo-agent.json'), 'utf8'),
      readFile(join(rootDir, 'services/seo-agent/wrangler.jsonc'), 'utf8'),
    ]);
    source = JSON.parse(sourceText);
    seo = JSON.parse(seoText.replace(/^\/\/[^\r\n]*(?:\r?\n|$)/, ''));
  } catch {
    throw new Error('Run npm run seo:configure or npm run seo:deploy to generate the existing SEO Worker configuration first.');
  }
  if (!/^[a-f0-9]{32}$/i.test(source.accountId || '') || !NAME.test(source.workerName || '')
      || typeof source.namespaceTitle !== 'string' || !NAME.test(source.namespaceTitle)) {
    throw new Error('The existing SEO Worker account or name is invalid.');
  }
  const bindings = Array.isArray(seo.kv_namespaces)
    ? seo.kv_namespaces.filter(binding => binding?.binding === 'OVERRIDES')
    : [];
  if (bindings.length !== 1 || !HEX_ID.test(bindings[0].id || '')) {
    throw new Error('The existing SEO Worker must have exactly one valid OVERRIDES KV namespace binding.');
  }
  return {
    accountId: source.accountId,
    workerName: source.workerName,
    namespaceTitle: source.namespaceTitle,
    namespaceId: bindings[0].id,
  };
}

function buildConfig(source) {
  return {
    $schema: '../seo-agent/node_modules/wrangler/config-schema.json',
    name: WORKER_NAME,
    account_id: source.accountId,
    main: './src/index.mjs',
    compatibility_date: '2025-06-17',
    workers_dev: true,
    observability: { enabled: true },
    kv_namespaces: [{ binding: 'OVERRIDES', id: source.namespaceId }],
    vars: {
      CF_ACCOUNT_ID: source.accountId,
      EXPECTED_KV_NAMESPACE_ID: source.namespaceId,
    },
  };
}

async function configure(rootDir = ROOT) {
  const source = await readSourceConfig(rootDir);
  const generated = buildConfig(source);
  await writeFile(join(rootDir, 'services/kv-explorer/wrangler.jsonc'), JSON.stringify(generated, null, 2) + '\n', { mode: 0o600 });
  return generated;
}

function requireCredentials(env, requireAutomationToken = true) {
  const cloudflareToken = env.CLOUDFLARE_API_TOKEN;
  const explorerToken = env.KV_EXPLORER_TOKEN;
  const automationToken = env.CLOUDFLARE_AUTOMATION_TOKEN;
  if (typeof cloudflareToken !== 'string' || !cloudflareToken.trim()) {
    throw new Error('Set CLOUDFLARE_API_TOKEN through your external secret manager.');
  }
  if (/\s/.test(cloudflareToken)) throw new Error('CLOUDFLARE_API_TOKEN must not contain whitespace.');
  if (typeof explorerToken !== 'string' || explorerToken.length < 32 || /\s/.test(explorerToken)) {
    throw new Error('KV_EXPLORER_TOKEN must be at least 32 characters and contain no whitespace.');
  }
  if (requireAutomationToken &&
      (typeof automationToken !== 'string' || automationToken.length < 32 || /\s/.test(automationToken))) {
    throw new Error('CLOUDFLARE_AUTOMATION_TOKEN must be at least 32 characters and contain no whitespace.');
  }
  const tokens = [cloudflareToken, explorerToken, automationToken, env.AGENT_TOKEN, env.MCP_AGENT_TOKEN].filter(Boolean);
  if (new Set(tokens).size !== tokens.length) {
    throw new Error('Cloudflare and SEO Worker credentials must all be distinct.');
  }
  return { cloudflareToken, explorerToken, automationToken };
}

async function verifySharedNamespace(client, source) {
  const namespace = await client.find('/storage/kv/namespaces', 'title', source.namespaceTitle);
  if (!namespace || namespace.id !== source.namespaceId) {
    throw new Error(`The configured KV namespace does not match the existing ${source.namespaceTitle} namespace.`);
  }
  const settings = (await client.request(`/workers/scripts/${source.workerName}/settings`)).result;
  const bindings = Array.isArray(settings?.bindings)
    ? settings.bindings.filter(binding => binding?.name === 'OVERRIDES' && binding?.type === 'kv_namespace')
    : [];
  if (bindings.length !== 1 || bindings[0].namespace_id !== source.namespaceId) {
    throw new Error('The live SEO Worker is not bound to the configured KV namespace; refusing to publish.');
  }
}

async function verifyExplorerBinding(client, namespaceId) {
  const settings = (await client.request(`/workers/scripts/${WORKER_NAME}/settings`)).result;
  const bindings = Array.isArray(settings?.bindings)
    ? settings.bindings.filter(binding => binding?.name === 'OVERRIDES' && binding?.type === 'kv_namespace')
    : [];
  if (bindings.length !== 1 || bindings[0].namespace_id !== namespaceId) {
    throw new Error('The Explorer Worker is not bound to the existing SEO KV namespace.');
  }
}

async function workerUrl(client) {
  const result = (await client.request('/workers/subdomain')).result;
  if (typeof result?.subdomain !== 'string' || !NAME.test(result.subdomain)) {
    throw new Error('Configure a workers.dev subdomain in your Cloudflare account before deploying.');
  }
  return `https://${WORKER_NAME}.${result.subdomain}.workers.dev`;
}

async function verifyHealth(url, explorerToken, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`${url}/health`, {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Explorer Worker health check failed.');
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Explorer Worker returned an invalid health response.');
  }
  if (data?.status !== 'ok') throw new Error('Explorer Worker returned an invalid health response.');

  const mcp = await fetchImpl(`${url}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${explorerToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!mcp.ok) {
    await mcp.body?.cancel();
    throw new Error('Authenticated Explorer MCP check failed.');
  }
  let tools;
  try {
    tools = await mcp.json();
  } catch {
    throw new Error('Explorer Worker returned an invalid MCP response.');
  }
  const toolNames = tools?.result?.tools?.map(tool => tool.name).sort();
  if (JSON.stringify(toolNames) !== JSON.stringify([
    'kv_delete_override', 'kv_get_value', 'kv_list_keys', 'kv_put_override',
    'pipeline_e2e_canary', 'pipeline_inspect_bindings', 'pipeline_reconcile_bindings', 'pipeline_run_e2e',
  ])) {
    throw new Error('Explorer Worker returned an unexpected MCP tool list.');
  }
}

async function deploy({ rootDir = ROOT, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { cloudflareToken, explorerToken, automationToken } = requireCredentials(env);
  const source = await readSourceConfig(rootDir);
  if (source.namespaceId === LOCAL_KV_ID) {
    throw new Error('The SEO Worker still has a local placeholder KV ID; run npm run seo:deploy first.');
  }
  const client = new CloudflareClient(source.accountId, cloudflareToken, fetchImpl);
  await verifySharedNamespace(client, source);
  const url = await workerUrl(client);
  await configure(rootDir);
  const childEnv = { ...env };
  delete childEnv.KV_EXPLORER_TOKEN;
  delete childEnv.CLOUDFLARE_AUTOMATION_TOKEN;
  await runWrangler(['deploy', '--dry-run', '--config', EXPLORER_CONFIG], {
    rootDir, env: childEnv, accountId: source.accountId,
  });
  await withSecretsFile({
    KV_EXPLORER_TOKEN: explorerToken,
    CLOUDFLARE_AUTOMATION_TOKEN: automationToken,
  }, filename =>
    runWrangler(['deploy', '--config', EXPLORER_CONFIG, '--secrets-file', filename], {
      rootDir, env: childEnv, accountId: source.accountId,
    }));
  await verifyExplorerBinding(client, source.namespaceId);
  await verifyHealth(url, explorerToken, fetchImpl);
  return { url, mcpUrl: `${url}/mcp` };
}

async function status({ rootDir = ROOT, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { cloudflareToken, explorerToken } = requireCredentials(env, false);
  const source = await readSourceConfig(rootDir);
  const client = new CloudflareClient(source.accountId, cloudflareToken, fetchImpl);
  await verifySharedNamespace(client, source);
  const url = await workerUrl(client);
  await verifyExplorerBinding(client, source.namespaceId);
  await verifyHealth(url, explorerToken, fetchImpl);
  return { url, mcpUrl: `${url}/mcp` };
}

const HELP = `Usage: node scripts/kv-explorer.mjs configure|deploy|status

configure  Generate ignored Wrangler config using the existing OVERRIDES binding.
deploy     Verify the live shared namespace, publish, and check the MCP tools.
status     Verify the live binding and deployed Worker health; no automation token needed.

deploy requires CLOUDFLARE_API_TOKEN, a separate KV_EXPLORER_TOKEN (32+
characters without whitespace) and CLOUDFLARE_AUTOMATION_TOKEN (32+ characters,
scoped to the Explorer Worker) from an external secret manager. Never pass
tokens as CLI arguments.
status requires CLOUDFLARE_API_TOKEN and KV_EXPLORER_TOKEN.
The deployment refuses the placeholder KV namespace and does not create a KV
namespace. Writes/deletes are restricted to override: keys and require confirm=true.
`;

export async function main(args = process.argv.slice(2)) {
  if (!args.length || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]))) {
    process.stdout.write(HELP);
    return;
  }
  if (args.length !== 1 || !['configure', 'deploy', 'status'].includes(args[0])) {
    throw new Error('Expected configure, deploy, or status. Use --help for usage.');
  }
  const command = args[0];
  if (command === 'configure') {
    const generated = await configure();
    process.stdout.write(`Prepared ${WORKER_NAME} using KV namespace ${generated.kv_namespaces[0].id}. Nothing was deployed.\n`);
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Deploy/status require Node 24+ with --use-env-proxy to preserve session network settings.');
  }
  const result = command === 'deploy' ? await deploy() : await status();
  process.stdout.write(`${command === 'deploy' ? 'Deployed and verified' : 'Verified'}: ${result.url}\nMCP endpoint: ${result.mcpUrl}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    let message = error instanceof Error ? error.message : 'KV Explorer command failed.';
    for (const value of [
      process.env.CLOUDFLARE_API_TOKEN,
      process.env.KV_EXPLORER_TOKEN,
      process.env.CLOUDFLARE_AUTOMATION_TOKEN,
    ]) {
      if (value) message = message.split(value).join('[REDACTED]');
    }
    process.stderr.write(`KV Explorer: ${message}\n`);
    process.exitCode = 1;
  });
}
