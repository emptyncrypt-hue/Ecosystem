# DuneSub website integrations: Axiom + PayPal Sandbox

## Public routes

- `/about`: Axiom observability overview; explain ingestion, query-backed telemetry and operational dashboards.
- `/services`: live telemetry dashboards. Render only measurements returned by the telemetry API; show an explicit unavailable/configuration state when no Axiom source is configured.
- `/gallery`: dashboard graphs only. Graph definitions are configuration-driven; do not include stock gallery or portfolio content.
- `/donate`: PayPal donation and webhook integration information. Clearly label Sandbox until live activation is explicitly approved.

## Axiom telemetry

Use Axiom's dataset ingest endpoint:

`POST https://<AXIOM_EDGE_DOMAIN>/v1/ingest/<AXIOM_DATASET>`

Send JSON events with a server-side API token in the Authorization Bearer header. Never expose the token to browser code. Use an ingest-only API token scoped to the intended dataset. The edge domain must match the Axiom account's configured deployment region; do not assume a region from the user's location.

Recommended normalized event envelope:

```json
{
  "_time": "ISO-8601 timestamp",
  "service": "dunesub",
  "environment": "sandbox",
  "source": "cloudflare-worker|seo-agent|protocolhub",
  "event": "request|latency|error|health",
  "route": "/services",
  "status": 200,
  "duration_ms": 12
}
```

Exclude credentials, authorization headers, payment data, raw webhook bodies, and unnecessary personal data. Dashboards must show source timestamps and freshness. A graph with no data must show an empty state, never synthetic values.

## PayPal Sandbox

Webhook receiver must use the PayPal Sandbox API host and Sandbox app credentials until verification and end-to-end tests pass. Use the PayPal `POST /v1/notifications/verify-webhook-signature` endpoint with the registered webhook ID and the original event body plus the transmission headers. Reject invalid signatures before any event processing.

Persist accepted event IDs under a unique constraint before downstream processing so redeliveries are idempotent. Keep a durable event/outbox record for retries; do not rely on an eventually consistent KV read-then-write as an idempotency lock. Return a 2xx response only after the verified event has been durably accepted. Process the outbox asynchronously and send only sanitized operational metadata to Axiom.

Minimum event tests:
- valid Sandbox signature accepted;
- invalid/missing signature rejected;
- wrong webhook ID rejected;
- duplicate event ID accepted idempotently without duplicate side effects;
- transient PayPal/Axiom failure retried from durable outbox;
- oversized/malformed payload rejected;
- no secrets or payment instrument data appear in logs.

## Required deployment configuration

Set secrets in Cloudflare Worker secret storage, never in Git:
- `AXIOM_API_TOKEN`
- `PAYPAL_CLIENT_ID`
- `PAYPAL_CLIENT_SECRET`
- `PAYPAL_WEBHOOK_ID`

Set non-secret Worker variables after confirming the Axiom account's edge deployment:
- `AXIOM_EDGE_DOMAIN`
- `AXIOM_DATASET`
- `PAYPAL_ENV=sandbox`

A durable D1 database binding and migration are required for webhook idempotency/outbox processing. Do not enable the PayPal webhook route in production until the binding, migration, Sandbox verification tests, and operational retry path are verified.

## Go-live gates

1. Axiom dataset and ingest-only token configured; test event visible in Axiom.
2. Live dashboard query returns real events with correct timestamps and empty-state behavior.
3. PayPal Sandbox webhook registered; valid signature verified server-side.
4. Duplicate event test proves one durable event and one side effect.
5. Outbox retry, error handling, and secret-redaction tests pass.
6. Public route HTML, titles, descriptions, canonical tags, sitemap and robots behavior verified.
7. Production activation separately approved; switch PayPal environment only after all gates pass.

## References

- Axiom API introduction: https://axiom.co/docs/restapi/introduction
- Axiom ingest API: https://axiom.co/docs/restapi/ingest
- Axiom query API: https://axiom.co/docs/restapi/query
- PayPal webhook integration: https://developer.paypal.com/api/rest/webhooks/rest/
- PayPal webhook verification API: https://developer.paypal.com/api/webhooks/v1/
