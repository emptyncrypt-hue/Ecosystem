import { createHmac, timingSafeEqual } from 'node:crypto';

export const PORTFOLIO_REPOSITORY = 'plamenrmihaylov-stack/plammih';

export function signWebhook(body, secret, algorithm = 'sha256') {
  if (!Buffer.isBuffer(body) && typeof body !== 'string') throw new Error('Webhook body must be a string or buffer');
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Webhook secret must contain at least 32 characters');
  const digest = createHmac(algorithm, secret).update(body).digest('hex');
  return `${algorithm}=${digest}`;
}

export function verifyWebhook(body, signature, secret) {
  if (typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  if (typeof secret !== 'string' || secret.length < 32) return false;
  let expected;
  try { expected = signWebhook(body, secret); } catch { return false; }
  const provided = Buffer.from(signature.slice(7), 'hex');
  const wanted = Buffer.from(expected.slice(7), 'hex');
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

export function validatePortfolioEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Invalid webhook event');
  const fullName = event.repository?.full_name;
  if (fullName && fullName !== PORTFOLIO_REPOSITORY) throw new Error('Webhook repository mismatch');
  if (typeof event.eventType !== 'string' && typeof event.action !== 'string') throw new Error('Webhook event type is missing');
  return event;
}

export async function deliverWebhook({ url, secret, eventType, event, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
  if (typeof url !== 'string') throw new Error('Webhook URL is required');
  if (!/^https:\/\//.test(url)) throw new Error('Webhook delivery requires HTTPS');
  const body = Buffer.from(JSON.stringify(validatePortfolioEvent({ ...event, eventType })));
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'DuneSub-Agent-Payload-Collector/1.5.2',
      'x-dunesub-event': eventType,
      'x-dunesub-signature': signWebhook(body, secret),
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Webhook delivery failed: HTTP ${response.status}`);
  return { delivered: true, status: response.status, eventType };
}
