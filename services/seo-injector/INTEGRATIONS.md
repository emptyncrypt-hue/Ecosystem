# DuneSub website integrations: Axiom + PayPal Sandbox

## Public routes

- `/about`: Axiom observability overview; explain ingestion, query-backed telemetry and operational dashboards.
- `/services`: live telemetry dashboards. Render only measurements returned by the telemetry API; show explicit unavailable/configuration and stale-data states.
- `/gallery`: dashboard graphs only. Graph definitions are configuration-driven; do not include stock gallery or portfolio content.
- `/donate`: PayPal donation and webhook integration information. Clearly label Sandbox until live activation is separately approved.

## Axiom API contract

Use the Axiom account's configured API domain. The default public API domain is `https://api.axiom.co`; set `AXIOM_DOMAIN` without a trailing slash. If the account uses a regional/custom edge domain, configure that exact domain rather than guessing.

| Signal / operation | Method and path | Required headers / body |
|---|---|---|
| Dataset ingest (JSON) | `POST {AXIOM_DOMAIN}/v1/ingest/{DATASET_NAME}` | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `Content-Type: application/json` |
| Dataset ingest (NDJSON) | Same ingest path | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `Content-Type: application/x-ndjson` |
| Dataset ingest (CSV) | Same ingest path | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `Content-Type: text/csv` |
| Dataset query (APL) | `POST {AXIOM_DOMAIN}/v1/datasets/{DATASET_NAME}/query` | `Authorization: Bearer {AXIOM_QUERY_TOKEN}`; `Content-Type: application/json`; JSON body containing `{"apl":"..."}` |
| OTLP traces (header dataset) | `POST {AXIOM_DOMAIN}/v1/traces` | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `X-Axiom-Dataset: {TRACES_DATASET}`; protobuf or JSON content type |
| OTLP logs (header dataset) | `POST {AXIOM_DOMAIN}/v1/logs` | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `X-Axiom-Dataset: {LOGS_DATASET}`; protobuf or JSON content type |
| OTLP metrics (header dataset) | `POST {AXIOM_DOMAIN}/v1/metrics` | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; `X-Axiom-Metrics-Dataset: {METRICS_DATASET}` |
| OTLP traces/logs/metrics (URL dataset) | `POST {AXIOM_DOMAIN}/v1/ingest/{DATASET_NAME}/traces`, `/logs`, or `/metrics` | `Authorization: Bearer {AXIOM_INGEST_TOKEN}`; signal-appropriate OTLP protobuf or JSON content type |

For standard JSON event ingestion, optionally use `X-Axiom-Event-Labels` when labels are required by the dataset/query design. Use the exact header syntax supported by the selected Axiom API version; do not place secrets in labels.

### Credential separation

- `AXIOM_INGEST_TOKEN`: server-side write-only/ingest-scoped credential for event and OTLP ingestion.
- `AXIOM_QUERY_TOKEN`: separate server-side query credential with only the dataset/query permissions needed by the dashboard API.
- Never send either token to the browser. The browser calls a DuneSub backend endpoint; the backend performs Axiom requests.
- Keep PayPal credentials completely separate from Axiom credentials.
- Do not log authorization headers, tokens, raw payment data, raw webhook bodies, or unnecessary personal data.

### Suggested Worker configuration

Non-secret variables:
- `AXIOM_DOMAIN=https://api.axiom.co` (replace only with the account's verified regional/custom domain when applicable)
- `AXIOM_EVENTS_DATASET`
- `AXIOM_TRACES_DATASET`
- `AXIOM_LOGS_DATASET`
- `AXIOM_METRICS_DATASET`

Worker secrets:
- `AXIOM_INGEST_TOKEN`
- `AXIOM_QUERY_TOKEN`

Do not invent dataset names. Require explicit configuration validation at startup and fail closed for missing tokens or dataset identifiers.

### Event envelope and dashboard behavior

Recommended normalized JSON event:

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

Dashboard query requests use the APL endpoint above. Query windows, dataset names and APL must be server-controlled or validated against an allowlist; do not accept arbitrary user-provided APL to execute with a privileged token. Render only actual returned measurements. Graphs must show source timestamps, freshness, query errors and empty states; never synthesize live values.

### Public telemetry endpoints

The website edge Worker exposes two read-only endpoints backed by the configured events dataset:

- `GET /api/telemetry/snapshot`: one bounded Axiom query; returns a sanitized event projection and explicit `ok`, `stale`, `empty`, `error`, or `unconfigured` state.
- `GET /api/telemetry/stream`: server-sent events (SSE). The Worker queries the same fixed APL window every 15 seconds and closes the stream after 50 seconds so EventSource can reconnect. The browser never receives an Axiom credential.

The query is fixed to the configured events dataset, a 15-minute window, descending event time, and at most 100 records. Gallery graph definitions are loaded from `services/seo-injector/src/dashboard-graphs.json`; only configured numeric fields present in returned records are plotted. Only `_time`/timestamp, `service`, `environment`, `source`, `event`, `route`, `status`, and `duration_ms` are projected to the browser. Samples older than two minutes are marked stale. Missing configuration returns an explicit unavailable state; empty or failed queries never produce placeholder values.

Required edge Worker configuration:

- `AXIOM_DOMAIN` (optional; defaults to `https://api.axiom.co`)
- `AXIOM_EVENTS_DATASET` (required non-secret dataset identifier)
- `AXIOM_QUERY_TOKEN` (required server-side secret, query-only)

The existing `AXIOM_INGEST_TOKEN` remains separate and is not used by the public query/stream handler. Configure the dataset variable and query secret in the Cloudflare Worker environment through the approved secret/configuration channel; do not commit values or paste credentials into GitHub issues. The Worker fails closed with HTTP 503 until both are configured.

## PayPal Sandbox

Webhook receiver must use the PayPal Sandbox API host and Sandbox app credentials until verification and end-to-end tests pass. Use the PayPal `POST /v1/notifications/verify-webhook-signature` endpoint with the registered webhook ID, original event body and transmission headers. Reject invalid signatures before event processing.

Persist accepted event IDs under a unique constraint before downstream processing so redeliveries are idempotent. Keep a durable event/outbox record for retries; do not rely on an eventually consistent KV read-then-write as an idempotency lock. Return a 2xx response only after the verified event has been durably accepted. Process the outbox asynchronously and send only sanitized operational metadata to Axiom.

Minimum event tests:
- valid Sandbox signature accepted;
- invalid/missing signature rejected;
- wrong webhook ID rejected;
- duplicate event ID accepted idempotently without duplicate side effects;
- transient PayPal/Axiom failure retried from durable outbox;
- oversized/malformed payload rejected;
- no secrets or payment instrument data appear in logs.

## PayPal deployment configuration

Worker secrets:
- `PAYPAL_CLIENT_ID`
- `PAYPAL_CLIENT_SECRET`
- `PAYPAL_WEBHOOK_ID`

Non-secret variable:
- `PAYPAL_ENV=sandbox`

A durable D1 database binding and migration are required for webhook idempotency/outbox processing. Do not enable the PayPal webhook route in production until the binding, migration, Sandbox verification tests, and operational retry path are verified.

## Go-live gates

1. Axiom domain is verified against the account; ingest-only token and dataset configured; test event visible in Axiom.
2. Query token is separate and least-privileged; a backend APL query returns real events with correct timestamps.
3. Dashboard routes show real values, query freshness and explicit empty/error states; no Axiom token is exposed to client bundles or network responses.
4. PayPal Sandbox webhook registered; valid signature verified server-side.
5. Duplicate event test proves one durable event and one side effect.
6. Outbox retry, error handling, and secret-redaction tests pass.
7. Public route HTML, titles, descriptions, canonical tags, sitemap and robots behavior verified.
8. Production activation separately approved; switch PayPal environment only after all gates pass.

## References

- Axiom API introduction: https://axiom.co/docs/restapi/introduction
- Axiom ingest API: https://axiom.co/docs/restapi/ingest
- Axiom query API: https://axiom.co/docs/restapi/query
- PayPal webhook integration: https://developer.paypal.com/api/rest/webhooks/rest/
- PayPal webhook verification API: https://developer.paypal.com/api/webhooks/v1/
