# GACC Gate-04: LOCKJAW recovery verification

This increment adds a repository-side fail-closed verifier. It does not operate a LOCKJAW actuator, deploy infrastructure, or claim that a real incident has been recovered.

## Evidence contract
A UTF-8 JSON proof uses schema `gacc.lockjaw.recovery.v1`. Its signed subject binds gate ID, incident ID, device ID, immutable build digest, 256-bit random nonce (base64url), restored manifest SHA-256, LOCKJAW state, restoration status, bounded timestamps, and the exact expected state transition.

Three independent Ed25519 signatures are mandatory: recovery signer, trusted leader, and independent observer. Domain-separated signatures bind role, key ID, and canonical subject. Trusted keys are supplied by the verifier caller; all three public keys and IDs must be distinct. No private keys or real identity values are stored in the repository.

## Replay protection
The verifier consumes the nonce only after all bindings and signatures validate. The store operation must be atomic, durable, and shared across verifier instances in production. `FileNonceStore` uses exclusive file creation and is single-host/durable-volume only, not a distributed database. Any storage error fails closed.

## Gate-04 receipt
A passing result includes the exact proof bytes (base64), SHA-256 of those exact bytes, all bindings, signer key IDs, verifier version, decision, and verification time. The only passing decision is `RECOVERY_VERIFIED_LOCKJAW_ENGAGED`; LOCKJAW must remain engaged.

## Verification and limitations
The Node test runner discovers the synthetic-key tests automatically. Tests cover positive verification, concurrent replay, missing attestations, subject mismatches, invalid transition, disengaged LOCKJAW, expiry/future issue time, key reuse, and nonce-store failure.

Unit tests do not constitute production acceptance. Real Gate-04 acceptance still requires configured trust roots, a shared atomic nonce store, real signed incident evidence, independent leader/observer authorities, and attachment of the generated receipt to the GACC incident evidence record. Until independently proven, Gate-04 remains NO-GO and LOCKJAW remains engaged.

## Canonical acceptance integration status
The current `inventory/acceptance-gates.json` and `verifyReceipts` generic receipt verifier do not yet register or consume this Gate-04 receipt schema. This recovery verifier is therefore an isolated evidence-verification component, not a completed release-gate integration. Do not treat its receipt or unit-test result as production Gate-04 acceptance; keep Gate-04 NO-GO and LOCKJAW engaged until the acceptance adapter, configured trust roots, shared nonce store, and real independent evidence are verified.
