# DuneSub Ecosystem — Next Block 0001

**Status:** implementation proposal; repository change only  
**Owner domain:** DuneSub Ecosystem Framework  
**Release posture:** fail-closed; no production mutation or chain transaction is implied by this document.

## 1. Inventory boundary

The DuneSub Framework inventory is the system-of-record boundary for:
- prompts, prompt versions, and prompt provenance;
- QA automation, platform engineering, development code, scripts, enclaves, and daemons;
- submerged-object and correlated-object test services, fixtures, model metrics, and test evidence;
- SEO agents, autonomous Workers, queues, and lifecycle definitions;
- policy decisions, approvals, deployment manifests, and reconciliation receipts.

Every object must carry a stable `object_id`, `object_type`, `environment`, `owner`, `version`, `content_digest`, `created_at`, and `retention_class`. Test/property ownership is explicit: submerged-object test assets are DuneSub inventory assets, not external property claims.

## 2. Next-block semantic contract

A block is an **evidence sequence**, not an instruction to mine, broadcast, or mutate an external chain.

Required fields:
- `block_id`: monotonically increasing integer allocated by the evidence registry;
- `previous_digest`: digest of the preceding finalized block;
- `manifest_digest`: SHA-256 of canonicalized manifest content;
- `policy_digest`: SHA-256 of the policy baseline used for evaluation;
- `qa_run_ids`: immutable references to relevant CI/QA executions;
- `approvals`: two distinct, independently authenticated approver identities;
- `decision`: `ALLOW`, `DENY`, or `HOLD`;
- `evidence_uri`: immutable or versioned evidence location;
- `chain_receipt`: optional chain, transaction, block, and finality metadata.

The registry rejects a missing predecessor, duplicate sequence, digest mismatch, replayed nonce, expired approval, missing second approver, or non-ALLOW release decision. A chain receipt is recorded only after an independent RPC/indexer confirms transaction inclusion and the required finality depth.

## 3. Policy enforcer

1. **Inventory:** enumerate repository objects and deployed resources separately.
2. **Normalize:** canonical JSON; UTF-8; recursively sorted object keys; explicit schema version.
3. **Hash:** SHA-256 manifest and policy digests.
4. **Authenticate:** verify Ed25519 evidence and trusted identity; TPM quote/PCR appraisal must come from a trusted verifier.
5. **Authorize:** require two distinct trusted approver keys for release. The proposer cannot approve their own proposal.
6. **Evaluate:** default DENY; return a signed decision with reason codes.
7. **Promote:** produce an approval intent only. Deployment is a separate workflow requiring the approved digest and environment-specific authorization.
8. **Reconcile:** compare desired manifest, Git commit, Worker version, database migration, and observed deployment receipt. Drift creates a HOLD/incident; never auto-overwrite production state.

No policy enforcer may silently redistribute raw personal data, secrets, credentials, private prompts, or device identifiers. Redistribution uses least-privilege scopes, data minimization, encryption in transit/at rest, and auditable consent/authority.

## 4. Data plane and lifecycle

| Tier | Responsibility | Design rule |
|---|---|---|
| Edge ingestion | Cloudflare Workers, authenticated queues | Validate schema, size, identity, replay nonce, and tenant scope before enqueue |
| Operational telemetry | TimescaleDB / PostgreSQL | Time partitioning, retention policies, compression, idempotent event IDs, bounded write retries |
| Analytics | BigQuery | Batch/stream via transactional outbox; deduplicate by event ID; schema evolution and lineage |
| Operational document/index | Firestore | Store compact metadata, object pointers, workflow state, and indexes; not a substitute for archival object storage |
| Cold archive | GCS lifecycle-managed storage | Versioned immutable evidence bundles, retention lock where legally appropriate, checksum verification |
| Observability | Axiom / Cloudflare telemetry | Metrics, logs, traces, correlation IDs; redact secrets and personal data |

Use a transactional outbox and replay-safe consumers between tiers. Record source offsets, watermarks, schema versions, row counts, and digest checks for every transfer. Backpressure, dead-letter queues, retry ceilings, and circuit breakers prevent an “endless” queue from becoming an unbounded cost or data-loss risk. Define finite retention, legal holds, deletion handling, RPO/RTO, and restore drills.

## 5. Agent and deployment lifecycle

Every agent/Worker/daemon follows: `PROPOSED → REVIEWED → QA_PASSED → APPROVED → DEPLOYED → OBSERVED → RECONCILED`. Failure transitions to `HOLD` or `ROLLED_BACK`. Each transition records actor, timestamp, artifact digest, environment, policy version, and run/receipt ID. CI can validate and prepare; it cannot bypass production approval.

SEO agents may generate draft metadata and content proposals. Publication requires schema validation, policy evaluation, human review where configured, and a separately authorized deployment. Keep Workers logs and traces enabled; use structured logs, bounded sampling, secrets bindings, and `ctx.waitUntil()` for background work.

## 6. Cloudflare / GitHub integration

- GitHub is the source of reviewed code, signed commits, CI evidence, and release manifests.
- Cloudflare Workers are execution surfaces; D1/KV/Queues are operational components, not the authoritative immutable audit ledger.
- Bind a Worker deployment to a Git commit and artifact digest in the release manifest. Cloudflare version IDs alone do not prove source provenance.
- Preserve existing routes. Validate DNS, Worker routes, bindings, health checks, and rollback targets before any production change.
- Use GitHub protected branches, required status checks, CODEOWNERS, signed commits, and two-person release approval before production promotion.

## 7. Blockchain boundary

The Solidity contract in `contracts/DuneSubEvidenceAnchor.sol` anchors only a digest and sequence metadata. It does not import data into devices, store prompts, redistribute telemetry, execute policy, or prove that off-chain content is truthful. Store sensitive evidence off-chain; anchor only non-sensitive cryptographic commitments. Verify chain ID, contract address, transaction receipt, event, and finality independently.

## 8. Acceptance criteria

- [ ] Manifest schema validation and canonicalization tests pass.
- [ ] SHA-256 digest recomputation matches the stored manifest.
- [ ] Ed25519 and trusted TPM-verifier evidence checks pass.
- [ ] Two distinct approvers are verified; self-approval is rejected.
- [ ] Replay, stale-term, missing-predecessor, and digest-tamper tests fail closed.
- [ ] TimescaleDB → BigQuery transfer is idempotent and reconciled by event IDs/counts/digests.
- [ ] Firestore contains metadata/pointers only; GCS archive restore and checksum tests pass.
- [ ] Worker version ↔ Git SHA ↔ artifact digest mapping is independently recorded.
- [ ] Royal Smoke and all required CI gates pass with inspectable job logs.
- [ ] No DNS, Worker, GCP, device, or chain mutation occurs without a separate approved deployment run.

**Current block:** 0001 (proposal).  
**Next block allocation:** only after Block 0001 is finalized by the configured evidence registry. Do not invent a chain block number or transaction hash.
