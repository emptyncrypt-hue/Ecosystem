const API = 'https://api.cloudflare.com/client/v4';
const WORKER_NAME = 'dunesub-kv-explorer';
const MAX_API_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_BINDINGS = 100;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const NAMESPACE_ID_RE = /^[a-f0-9]{32}$/i;
const VERSION_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export class PipelineError extends Error {}

function configFor(env) {
  const accountId = env.CF_ACCOUNT_ID;
  const namespaceId = env.EXPECTED_KV_NAMESPACE_ID;
  const token = env.CLOUDFLARE_AUTOMATION_TOKEN;
  if (!ACCOUNT_ID_RE.test(accountId || '') || !NAMESPACE_ID_RE.test(namespaceId || '') ||
      namespaceId === '00000000000000000000000000000000' ||
      typeof token !== 'string' || token.length < 32 || /\s/.test(token)) {
    throw new PipelineError('Cloudflare automation is not configured with a live account, namespace, and scoped token.');
  }
  return { accountId, namespaceId, token };
}

async function readJsonBounded(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_API_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new PipelineError('Cloudflare returned an oversized Worker version.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new PipelineError('Cloudflare returned an empty response.');
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_API_RESPONSE_BYTES) {
        void reader.cancel().catch(() => {});
        throw new PipelineError('Cloudflare returned an oversized Worker version.');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The response stream may already have been cancelled at the size limit.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new PipelineError('Cloudflare returned invalid JSON.');
  }
}

async function cloudflareRequest(env, path, { method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  const { accountId, token } = configFor(env);
  if (!/^\/workers\/(?:scripts\/dunesub-kv-explorer\/deployments|workers\/dunesub-kv-explorer\/versions(?:\/[a-f0-9-]+)?(?:\?include=modules)?)$/.test(path)) {
    throw new PipelineError('Cloudflare operation is outside the Explorer Worker allowlist.');
  }
  let response;
  try {
    response = await fetchImpl(`${API}/accounts/${accountId}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new PipelineError('Cloudflare Worker API request failed; check the scoped automation token and network.');
  }
  let data;
  try {
    data = await readJsonBounded(response);
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError('Cloudflare returned an unreadable Worker API response.');
  }
  if (!response.ok || data?.success !== true) {
    throw new PipelineError(`Cloudflare rejected the allowlisted Worker API operation (HTTP ${response.status}).`);
  }
  return data.result;
}

async function activeVersion(env, fetchImpl) {
  const deployments = await cloudflareRequest(
    env,
    `/workers/scripts/${WORKER_NAME}/deployments`,
    { fetchImpl },
  );
  const active = deployments?.deployments?.[0];
  if (!active || !Array.isArray(active.versions) || active.versions.length !== 1 ||
      active.versions[0]?.percentage !== 100 || !VERSION_ID_RE.test(active.versions[0]?.version_id || '')) {
    throw new PipelineError('The Explorer Worker must have one active 100% deployment before binding automation can proceed.');
  }
  const versionId = active.versions[0].version_id;
  const version = await cloudflareRequest(
    env,
    `/workers/workers/${WORKER_NAME}/versions/${versionId}?include=modules`,
    { fetchImpl },
  );
  if (!version || version.id !== versionId || !Array.isArray(version.bindings) ||
      version.bindings.length > MAX_BINDINGS || typeof version.main_module !== 'string' ||
      !Array.isArray(version.modules) || !version.modules.length ||
      !version.modules.some(module => module?.name === version.main_module &&
        module.content_type === 'application/javascript+module' &&
        typeof module.content_base64 === 'string')) {
    throw new PipelineError('The active Explorer Worker version is incomplete; refusing to replace it.');
  }
  return { deployment: active, version };
}

function bindingState(bindings, namespaceId) {
  if (!Array.isArray(bindings) || bindings.length > MAX_BINDINGS) {
    throw new PipelineError('The active Explorer Worker has an invalid or oversized binding list.');
  }
  const target = bindings.filter(binding => binding?.name === 'OVERRIDES');
  if (target.length > 1) throw new PipelineError('The active Worker has duplicate OVERRIDES bindings; refusing to reconcile.');
  const matching = target.length === 1 && target[0].type === 'kv_namespace' &&
    target[0].namespace_id === namespaceId;
  const names = new Set();
  for (const binding of bindings) {
    if (!binding || typeof binding.name !== 'string' || !binding.name || names.has(binding.name)) {
      throw new PipelineError('The active Worker has an invalid or duplicate binding name; refusing to reconcile.');
    }
    names.add(binding.name);
  }
  return { matching, target };
}

function bindingSummary(bindings, namespaceId) {
  const { matching, target } = bindingState(bindings, namespaceId);
  return {
    worker: WORKER_NAME,
    binding: 'OVERRIDES',
    expectedNamespaceId: namespaceId,
    actualNamespaceId: target[0]?.namespace_id ?? null,
    status: matching ? 'ready' : 'drift',
    otherBindings: bindings.filter(binding => binding.name !== 'OVERRIDES')
      .map(binding => ({ name: binding.name, type: binding.type })),
  };
}

export async function inspectBindings(env, fetchImpl = globalThis.fetch) {
  const { namespaceId } = configFor(env);
  const { deployment, version } = await activeVersion(env, fetchImpl);
  return {
    ...bindingSummary(version.bindings, namespaceId),
    activeVersionId: version.id,
    deploymentId: deployment.id,
  };
}

export async function reconcileBindings(env, fetchImpl = globalThis.fetch) {
  const { namespaceId } = configFor(env);
  const { deployment, version } = await activeVersion(env, fetchImpl);
  const state = bindingSummary(version.bindings, namespaceId);
  if (state.status === 'ready') {
    return {
      changed: false,
      ...state,
      activeVersionId: version.id,
      deploymentId: deployment.id,
    };
  }
  const bindings = version.bindings
    .filter(binding => binding.name !== 'OVERRIDES')
    .map(binding => ({ type: 'inherit', name: binding.name, version_id: version.id }));
  bindings.push({ type: 'kv_namespace', name: 'OVERRIDES', namespace_id: namespaceId });
  const versionRequest = {
    annotations: { 'workers/message': 'Reconcile KV Explorer OVERRIDES binding' },
    bindings,
    compatibility_date: version.compatibility_date,
    ...(Array.isArray(version.compatibility_flags) ? { compatibility_flags: version.compatibility_flags } : {}),
    main_module: version.main_module,
    modules: version.modules.map(({ name, content_type, content_base64 }) => ({
      name, content_type, content_base64,
    })),
    ...(version.cache_options ? { cache_options: version.cache_options } : {}),
    ...(version.limits ? { limits: version.limits } : {}),
    ...(version.usage_model ? { usage_model: version.usage_model } : {}),
    ...(version.assets ? { assets: version.assets } : {}),
  };
  const created = await cloudflareRequest(
    env,
    `/workers/workers/${WORKER_NAME}/versions`,
    { method: 'POST', body: versionRequest, fetchImpl },
  );
  if (!created || !VERSION_ID_RE.test(created.id || '')) {
    throw new PipelineError('Cloudflare did not return a valid reconciled Worker version.');
  }
  const deploymentResult = await cloudflareRequest(
    env,
    `/workers/scripts/${WORKER_NAME}/deployments`,
    {
      method: 'POST',
      body: {
        strategy: 'percentage',
        versions: [{ version_id: created.id, percentage: 100 }],
        annotations: { 'workers/message': 'Deploy reconciled KV Explorer binding' },
      },
      fetchImpl,
    },
  );
  if (!deploymentResult?.id) {
    throw new PipelineError('Cloudflare did not confirm the reconciled Worker deployment.');
  }
  const verify = await inspectBindings(env, fetchImpl);
  if (verify.status !== 'ready' || verify.activeVersionId !== created.id) {
    throw new PipelineError('The deployed Worker binding did not match the expected shared KV namespace.');
  }
  return { changed: true, ...verify };
}

export async function exerciseKvBinding(env) {
  const key = `__kv-explorer-e2e:${crypto.randomUUID()}`;
  const value = JSON.stringify({ run: crypto.randomUUID(), createdAt: new Date().toISOString() });
  let cleanupError;
  try {
    await env.OVERRIDES.put(key, value, { expirationTtl: 300 });
    const observed = await env.OVERRIDES.get(key);
    if (observed !== value) throw new PipelineError('Remote KV canary read did not match the value written.');
  } finally {
    try {
      await env.OVERRIDES.delete(key);
    } catch {
      cleanupError = true;
    }
  }
  if (cleanupError) {
    throw new PipelineError('Remote KV canary cleanup failed; its five-minute expiration is the fallback.');
  }
  return { passed: true, keyPrefix: '__kv-explorer-e2e:', cleaned: true, fallbackTtlSeconds: 300 };
}
