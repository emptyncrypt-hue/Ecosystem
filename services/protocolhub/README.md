# ProtocolHub HTTPS runtime

This is a standalone Node.js HTTPS listener. It binds TLS directly (TLS 1.3 only); it does not open a plaintext HTTP port or redirect HTTP. It is intentionally separate from the SEO Worker and from the repository synchronization tools.

## Current safety posture

The checked-in `config/protocolhub.json` is authoritative for the runtime's required baseline. Startup fails closed unless all of the following remain true:

- `executionMode` is `dryRun`, `homeSafeMode` is `true`, and `killswitchActive` is `true`.
- Request bodies are limited to 8,388,608 bytes (8 MiB), counted as streamed bytes before JSON parsing.
- Only `application/json` with identity content encoding is accepted.
- Oversized requests receive HTTP 413. Their bodies are discarded; the bounded in-memory rejection ring stores metadata only (at most 100 records).
- The identity-registry schema must be supplied as a separate JSON Schema file. Startup refuses missing schemas and refuses schema keywords outside the runtime's implemented subset, rather than silently skipping validation.
- `/api/v1/evaluate` validates JSON and the supplied schema, then returns HTTP 503 while the kill switch is active. No device action or evaluation side effect is executed.

The schema validator supports `type`, `required`, `properties`, `additionalProperties`, `items`, `enum`, `const`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `minItems`, `maxItems`, `minProperties`, and `maxProperties`, plus annotation keywords. Unsupported keywords fail startup. Supply the actual, approved Dune-sub identity-registry schema; do not substitute a guessed schema.

## Run locally

Requires Node.js 22.8 or later and a certificate/key pair trusted by the calling client.

```sh
export PROTOCOLHUB_IDENTITY_SCHEMA_FILE=/secure/path/identity-registry.schema.json
export PROTOCOLHUB_TLS_CERT_FILE=/secure/path/server-cert.pem
export PROTOCOLHUB_TLS_KEY_FILE=/secure/path/server-key.pem
export HOST=127.0.0.1
export PORT=3000
node services/protocolhub/server.mjs
```

The key file must be readable only by the service identity. Do not commit private keys, certificates containing private material, schema secrets, or credentials. The process binds HTTPS directly; a reverse proxy or Cloud Run deployment requires a separately reviewed trusted-ingress adapter and must not forward arbitrary client-supplied forwarding headers as proof of HTTPS.

## Endpoints

- `GET /health`: liveness and safety posture only; it does not prove that a downstream evaluator is deployed.
- `POST /api/v1/evaluate`: bounded JSON intake, schema validation, then HTTP 503 because the kill switch is active.

## Deliberately not implemented

There is no production evaluator, persistent/distributed idempotency store, durable DLQ, IAM policy, device-policy propagation, or cloud deployment in this change. The config requires idempotency, but no request can reach an evaluator while the kill switch is active. Before enabling evaluation, provide a reviewed evaluator and an atomic, durable idempotency adapter (claim/replay/conflict/complete semantics), the authoritative registry schema, and an ingress/IAM deployment design. Do not disable the kill switch as part of this PR.


## Hosting profiles

Two deployment profiles are now provided; choose the one matching the target environment:

- **Standalone HTTPS:** continue using `server.mjs` with TLS 1.3 and the systemd example.
- **Google Cloud Run:** use `cloudrun-adapter.mjs` and the container `Dockerfile`. Cloud Run terminates public TLS; the adapter accepts HTTP only on the private platform-to-container hop and refuses to start outside Cloud Run. Restrict ingress to `internal-and-cloud-load-balancing`, require IAM authentication, and front external access with a reviewed HTTPS load balancer.

See [hosting.md](./hosting.md) for deployment prerequisites and operator verification. These are implementation artifacts only: no cloud resources or standalone host have been provisioned, and no deployment or traffic cutover has occurred.
