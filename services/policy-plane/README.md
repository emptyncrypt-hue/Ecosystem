# DuneSub Global Policy Plane

This is a reviewed-code proposal for three independently deployable Workers. It is not deployed by this PR. Existing production routes, DNS, SEO Workers, GCE/GKE workloads, secrets, and queue topology remain unchanged.

## Worker podium

- dunesub-election-coordinator: validates signed election letters; one Durable Object per cluster serializes short-lived leader leases. The monotonic term is a fencing token; stale terms and replayed nonces fail closed. This is a lease arbiter, not a distributed consensus protocol; candidate selection/voting must be independently authorized upstream.
- dunesub-evidence-verifier: checks bounded payload SHA-256, device Ed25519 signatures, one-time per-device nonces, and a separately signed TPM-verifier verdict bound to device, build, nonce, quote digest, and PCR-policy digest.
- dunesub-release-gate: requires two distinct trusted Ed25519 key IDs over one release manifest and emits a plan-only release intent. It does not deploy or mutate DNS.

## Trust contract

- Trusted key maps are injected at deployment as Cloudflare secrets/vars. No private keys or production trust roots are committed.
- Signatures cover canonical JSON with recursively sorted object keys. All producers must use this exact canonicalization.
- SHA-256 digests are lowercase hex; Ed25519 keys/signatures use unpadded base64url.
- Election leases are limited to 60 seconds; each cluster has its own Durable Object identity.
- TPM quote parsing and PCR appraisal remain the responsibility of a separate trusted verifier. This plane accepts only that verifier's signed verdict; it does not pretend a boolean device field proves TPM state.
- Release authorization does not replace GitHub protected-environment review, OIDC, GCP IAM, Cloudflare account permissions, or DNS zone approvals.

## Cross-environment release path

Source commit pin -> reproducible build -> immutable artifact digest -> policy digest -> device/build/incident/nonce evidence -> independent TPM verifier assertion -> two-person release signature -> GitHub Actions required checks -> target-specific GCP WIF / GKE IAM / Cloudflare Worker / DNS approval -> canary -> health verification -> staged promotion.

The release podium ranks candidates by gate completeness and provenance, not by a mutable score supplied by a candidate.

## Blockchain boundary

An append-only hash chain or later on-chain anchor can make evidence tampering evident. Blockchain consensus is not a substitute for identity, authorization, TPM appraisal, release review, or deployment IAM. If on-chain anchoring is introduced, anchor immutable evidence digests only; keep verification code, policy definitions, and trust-root rotation in reviewed source control with independent signing authority.

## Rollout boundary

The next stage is to add queue and Workflow bindings, GitHub OIDC dispatch, scoped GCP WIF roles for the actual GCE/GKE projects, and Cloudflare DNS/Worker deployment environments. Each target must be dry-run and promoted independently. The connected Cloudflare account currently exposes the active dunesub.de zone; dunesub.uk was not returned by the zone inventory, so no UK DNS changes are inferred or attempted.
