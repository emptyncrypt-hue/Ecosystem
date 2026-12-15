import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PipelineError,
  exerciseKvBinding,
  inspectBindings,
  reconcileBindings,
} from '../src/cloudflare-pipeline.mjs';

const ACCOUNT_ID = 'a'.repeat(32);
const NAMESPACE_ID = 'b'.repeat(32);
const OTHER_NAMESPACE_ID = 'c'.repeat(32);
const INITIAL_VERSION_ID = '11111111-1111-4111-8111-111111111111';
const CREATED_VERSION_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'cloudflare-automation-token-' + 'x'.repeat(40);
const env = {
  CF_ACCOUNT_ID: ACCOUNT_ID,
  EXPECTED_KV_NAMESPACE_ID: NAMESPACE_ID,
  CLOUDFLARE_AUTOMATION_TOKEN: TOKEN,
};

function apiResponse(result, status = 200) {
  return new Response(JSON.stringify({ success: true, result }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function version(id, namespaceId = OTHER_NAMESPACE_ID) {
  return {
    id,
    bindings: [
      { type: 'kv_namespace', name: 'OVERRIDES', namespace_id: namespaceId },
      { type: 'service', name: 'SEO_SERVICE', service: 'dunesub-seo-agent' },
    ],
    compatibility_date: '2025-06-17',
    main_module: 'index.js',
    modules: [{
      name: 'index.js',
      content_type: 'application/javascript+module',
      content_base64: 'ZXhwb3J0IGRlZmF1bHQgKHJlcXVlc3QsIGVudikgPT4gZW52Ow==',
    }],
  };
}

function deployment(id) {
  return { id: `deployment-${id}`, versions: [{ version_id: id, percentage: 100 }] };
}

describe('Cloudflare Worker binding pipeline', () => {
  it('inspects only the configured Worker and reports namespace drift', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url: new URL(url), options });
      if (new URL(url).pathname.endsWith('/deployments')) {
        return apiResponse({ deployments: [deployment(INITIAL_VERSION_ID)] });
      }
      return apiResponse(version(INITIAL_VERSION_ID));
    };

    const state = await inspectBindings(env, fetchImpl);
    assert.equal(state.status, 'drift');
    assert.equal(state.actualNamespaceId, OTHER_NAMESPACE_ID);
    assert.deepEqual(state.otherBindings, [{ name: 'SEO_SERVICE', type: 'service' }]);
    assert.deepEqual(calls.map(call => call.url.pathname), [
      `/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/dunesub-kv-explorer/deployments`,
      `/client/v4/accounts/${ACCOUNT_ID}/workers/workers/dunesub-kv-explorer/versions/${INITIAL_VERSION_ID}`,
    ]);
    assert.ok(calls.every(call => call.options.headers.authorization === `Bearer ${TOKEN}`));
  });

  it('refuses split traffic and preserves other bindings when reconciling', async () => {
    let activeVersionId = INITIAL_VERSION_ID;
    let createdVersionRequest;
    const fetchImpl = async (url, options) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/deployments') && options.method === 'POST') {
        activeVersionId = CREATED_VERSION_ID;
        return apiResponse({ id: 'deployment-new' });
      }
      if (parsed.pathname.endsWith('/deployments')) {
        return apiResponse({ deployments: [deployment(activeVersionId)] });
      }
      if (parsed.pathname.endsWith('/versions') && options.method === 'POST') {
        createdVersionRequest = JSON.parse(options.body);
        return apiResponse({ id: CREATED_VERSION_ID });
      }
      const id = parsed.pathname.split('/').pop();
      return apiResponse(version(id, id === CREATED_VERSION_ID ? NAMESPACE_ID : OTHER_NAMESPACE_ID));
    };

    const result = await reconcileBindings(env, fetchImpl);
    assert.equal(result.changed, true);
    assert.equal(result.status, 'ready');
    assert.equal(result.activeVersionId, CREATED_VERSION_ID);
    assert.deepEqual(createdVersionRequest.bindings, [
      { type: 'inherit', name: 'SEO_SERVICE', version_id: INITIAL_VERSION_ID },
      { type: 'kv_namespace', name: 'OVERRIDES', namespace_id: NAMESPACE_ID },
    ]);
    assert.deepEqual(createdVersionRequest.modules, version(INITIAL_VERSION_ID).modules);

    const splitTrafficFetch = async url => {
      assert.ok(new URL(url).pathname.endsWith('/deployments'));
      return apiResponse({
        deployments: [{
          id: 'split',
          versions: [
            { version_id: INITIAL_VERSION_ID, percentage: 50 },
            { version_id: CREATED_VERSION_ID, percentage: 50 },
          ],
        }],
      });
    };
    await assert.rejects(inspectBindings(env, splitTrafficFetch), PipelineError);
  });

  it('deletes a successful canary and reports the expiry fallback if cleanup fails', async () => {
    const writes = [];
    const deletes = [];
    const kv = {
      async put(key, value, options) {
        writes.push({ key, value, options });
        this.value = value;
      },
      async get() {
        return this.value;
      },
      async delete(key) {
        deletes.push(key);
      },
    };
    const passed = await exerciseKvBinding({ OVERRIDES: kv });
    assert.equal(passed.passed, true);
    assert.equal(passed.cleaned, true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].options.expirationTtl, 300);
    assert.deepEqual(deletes, [writes[0].key]);
    assert.match(writes[0].key, /^__kv-explorer-e2e:/);

    const failedCleanup = {
      ...kv,
      async delete() {
        throw new Error('simulated cleanup failure');
      },
    };
    await assert.rejects(
      exerciseKvBinding({ OVERRIDES: failedCleanup }),
      /five-minute expiration is the fallback/,
    );
  });
});
