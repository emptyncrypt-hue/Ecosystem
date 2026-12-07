# ProtocolHub hosting profiles

Both hosting profiles use the same fail-closed request handler and checked-in security configuration. Neither profile enables evaluation or changes the kill switch.

## A. Standalone HTTPS

The existing `server.mjs` is the standalone profile. It binds TLS 1.3 directly and does not create an HTTP listener.

1. Install Node.js 22.8 or later and copy the repository to `/opt/dunesub-ecosystem`.
2. Create a dedicated `protocolhub` OS account.
3. Place the approved identity-registry schema, TLS certificate chain, and private key outside the repository. Restrict the private key to the service account (for example mode 0400).
4. Create `/etc/protocolhub/protocolhub.env` with:
   ```sh
   PROTOCOLHUB_IDENTITY_SCHEMA_FILE=/etc/protocolhub/identity-registry.schema.json
   PROTOCOLHUB_TLS_CERT_FILE=/etc/protocolhub/tls/fullchain.pem
   PROTOCOLHUB_TLS_KEY_FILE=/etc/protocolhub/tls/privkey.pem
   HOST=0.0.0.0
   PORT=3000
   ```
5. Review and install `protocolhub.service.example` as a systemd unit. Restrict inbound network access to the intended trusted clients; use mTLS at a separately reviewed edge if client identity is required.
6. Verify the TLS certificate chain and hostname from a client, then check `GET /health`. Do not infer production readiness from a successful liveness response.

## B. Google Cloud Run with trusted ingress

Cloud Run terminates public TLS at its managed ingress. The container listener is HTTP on the platform-provided `PORT`; this is not a public plaintext endpoint. The adapter refuses to start unless `K_SERVICE` is present and the authoritative schema file is mounted.

### Required perimeter

- Deploy with Cloud Run ingress set to `internal-and-cloud-load-balancing`; do not use `all`.
- Require Cloud Run IAM authentication (do not grant `allUsers` or `allAuthenticatedUsers`).
- Expose external traffic only through a Google Cloud external Application Load Balancer with a managed certificate and HTTPS frontend. Attach Cloud Armor policy if required by the threat model.
- Configure the load balancer backend to the serverless NEG for this service. Do not expose a direct public route around the load balancer.
- Use a dedicated runtime service account with only Secret Manager accessor on the specific schema secret and only the other permissions the service actually needs. No broad project Editor role.
- Mount the schema secret as a read-only file at `/var/run/secrets/protocolhub/identity-registry.schema.json`; set `PROTOCOLHUB_IDENTITY_SCHEMA_FILE` to that path. Never bake the schema or credentials into the image.
- Cloud Run TLS termination means the container must not expect a TLS certificate/key. Do not trust arbitrary `X-Forwarded-Proto` headers as proof of HTTPS; the ingress perimeter, IAM, and load-balancer configuration are the trust boundary.

### Build and deploy (operator-reviewed)

Build from the repository root:

```sh
gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT/REPOSITORY/protocolhub:VERSION
```

Deploy with a dedicated service identity and restrictive ingress:

```sh
gcloud run deploy protocolhub \
  --image REGION-docker.pkg.dev/PROJECT/REPOSITORY/protocolhub:VERSION \
  --region REGION \
  --service-account protocolhub-runtime@PROJECT.iam.gserviceaccount.com \
  --ingress internal-and-cloud-load-balancing \
  --no-allow-unauthenticated \
  --port 8080 \
  --set-env-vars PROTOCOLHUB_IDENTITY_SCHEMA_FILE=/var/run/secrets/protocolhub/identity-registry.schema.json \
  --update-secrets /var/run/secrets/protocolhub/identity-registry.schema.json=PROTOCOLHUB_IDENTITY_SCHEMA:latest
```

The example assumes the Secret Manager volume/file mapping is supported by the selected Cloud Run deployment interface; validate the generated revision configuration and mount semantics before rollout. If the CLI form differs in the target region/project, configure the same read-only secret volume in the Cloud Run service YAML instead. Do not substitute an environment variable containing the schema for a file path.

Before directing traffic, inspect the service ingress, IAM policy, load balancer URL map, serverless NEG, certificate status, Cloud Armor policy, secret mount, runtime service account, and revision health. Use a staged test backend and keep production traffic detached until those checks pass.

## Shared prerequisites and limitations

- Supply the actual approved Dune-sub identity-registry JSON Schema. The repository currently does not contain it; the adapter intentionally refuses startup without it.
- Both profiles enforce the configured 8 MiB streamed body ceiling, JSON content type, schema validation, bounded metadata-only oversize event tracking, and HTTP 503 while the kill switch is active.
- No production evaluator, durable idempotency store, durable DLQ, device action, or policy propagation is included.
- This change adds deployment adapters and examples only. It does not create cloud resources, provision certificates/secrets, configure IAM, deploy a revision, attach a load balancer, or route traffic.
