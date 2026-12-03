# Gate-04 canonical acceptance adapter

## Decision

Use Firestore as the shared replay ledger and evidence record store. The acceptance adapter verifies the canonical repository inventory, binds the recovery proof to the exact bytes of `inventory/repository.json`, validates the three independent Ed25519 attestations, and commits the nonce tombstone and complete receipt in one Firestore transaction.

This replaces the single-host file nonce store for production integration. The file store remains suitable only for local tests. No production trust roots or real recovery evidence are supplied by this change.

## Required runtime wiring

Construct an authenticated Firestore client in the GACC service using Google Cloud Application Default Credentials or Workload Identity Federation. Do not embed service-account keys, public-key trust roots, or access tokens in source control.

Call:

```js
import { verifyGate04Acceptance } from './src/gate04-acceptance.mjs';

const receipt = await verifyGate04Acceptance({
  root: process.cwd(),
  proofBytes,                 // exact uploaded UTF-8 JSON bytes
  expected: {
    incidentId,
    deviceId,
    buildDigest,              // sha256:<64 lowercase hex>
    nonce,                    // 32-byte base64url nonce
    manifestDigest            // sha256 of exact inventory/repository.json bytes
  },
  trustedKeys: {
    recovery: { keyId, publicKeyPem },
    trustedLeader: { keyId, publicKeyPem },
    independentObserver: { keyId, publicKeyPem }
  },
  firestore                     // authenticated @google-cloud/firestore client
});
```

The runtime must obtain each trusted public key from an independently governed trust registry. Recovery, trusted-leader, and independent-observer roles must use distinct Ed25519 keys and distinct authorization domains. Never generate or accept production trust roots from the proof itself.

## Atomicity and replay protection

The adapter performs all cryptographic and subject checks before writing. It then uses one Firestore transaction to create:
- a nonce tombstone scoped to gate + incident + device + build;
- the evidence record containing the exact proof bytes (base64), proof SHA-256, signer key IDs, decision and full verifier receipt.

Both writes succeed or neither does. A duplicate nonce is rejected. Firestore transactions provide cross-instance concurrency control; grant the service only the minimum read/create permissions on the two collections. Retain nonce tombstones for at least the maximum proof validity and incident-retention period. Configure Firestore TTL only after confirming the applicable audit-retention policy.

## Operational controls

- Keep LOCKJAW engaged throughout recovery verification. A successful receipt means recovery evidence was verified while LOCKJAW remained engaged; it does not authorize unlocking.
- Do not let this adapter issue a state-transition command. A separate trusted-leader-controlled workflow must evaluate the receipt and independently authorize any later transition.
- Persist and audit the returned evidence record ID. Treat a Firestore write failure as NO-GO.
- Pin trust-key IDs and rotate keys through an audited trust-registry process. Reject shared keys across roles.
- Alert on invalid signatures, subject mismatches, replay attempts, expired proofs and Firestore failures.
- Production acceptance still requires real incident evidence, production trust roots, deployed Firestore IAM, and an independently observed state transition. Synthetic unit tests are not production proof.

## Verification

The unit tests use an in-memory Firestore contract fake to verify atomic two-record writes, replay rejection, concurrency and fail-closed behavior. They do not prove a live Firestore deployment or production IAM configuration.
