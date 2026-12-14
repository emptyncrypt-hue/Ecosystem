import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverWebhook, signWebhook, validatePortfolioEvent, verifyWebhook, PORTFOLIO_REPOSITORY } from '../services/agent-payload-collector/webhook.mjs';

const secret = 'test-webhook-secret-at-least-32-characters';

test('HMAC webhook signatures verify and reject tampering', () => {
  const body = Buffer.from('{"event":"collector.ready"}');
  const signature = signWebhook(body, secret);
  assert.equal(verifyWebhook(body, signature, secret), true);
  assert.equal(verifyWebhook(Buffer.from('{"event":"tampered"}'), signature, secret), false);
  assert.equal(verifyWebhook(body, 'sha256=bad', secret), false);
});

test('portfolio repository events are allowlisted', () => {
  assert.equal(validatePortfolioEvent({ eventType: 'push', repository: { full_name: PORTFOLIO_REPOSITORY } }).eventType, 'push');
  assert.throws(() => validatePortfolioEvent({ eventType: 'push', repository: { full_name: 'other/repository' } }), /repository mismatch/);
  assert.throws(() => validatePortfolioEvent({ repository: { full_name: PORTFOLIO_REPOSITORY } }), /event type is missing/);
});

test('outbound delivery signs the exact body and requires HTTPS', async () => {
  let captured;
  const result = await deliverWebhook({
    url: 'https://example.com/webhooks/portfolio', secret,
    eventType: 'collector.ready',
    event: { repository: { full_name: PORTFOLIO_REPOSITORY } },
    fetchImpl: async (url, options) => { captured = { url, options }; return { ok: true, status: 202 }; }
  });
  assert.deepEqual(result, { delivered: true, status: 202, eventType: 'collector.ready' });
  assert.equal(captured.options.headers['x-dunesub-event'], 'collector.ready');
  assert.equal(verifyWebhook(captured.options.body, captured.options.headers['x-dunesub-signature'], secret), true);
  await assert.rejects(() => deliverWebhook({ url: 'http://127.0.0.1/webhook', secret, eventType: 'test', event: {} }), /requires HTTPS/);
});
