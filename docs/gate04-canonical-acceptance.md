# Gate-04 canonical acceptance adapter

## Acceptance boundary

Gate-04 is a required canonical release acceptance condition. A passing result requires all of the following:

- the canonical repository inventory and its exact bytes verify;
- incident, device, immutable build digest, 256-bit nonce and manifest digest match the submitted proof;
- recovery, trusted-leader and independent-observer roles sign the same domain-separated subject with distinct trusted Ed25519 keys;
- LOCKJAW remains engaged;
- an independent state observer confirms the actual permitted transition and returns a bound observation including source ID, observation time and SHA-256 evidence digest;
- a Firestore transaction atomically creates the nonce tombstone and evidence record.

A signed transition claim alone is not independent state evidence. The adapter now requires an explicit `stateTransitionVerifier` backed by an authoritative observer. Do not implement this callback by reading the submitted proof or by echoing its claims.

## Runtime wiring

Construct an authenticated Firestore client using Google Cloud Application Default Credentials or Workload Identity Federation. Obtain all trusted Ed25519 public keys from an independently governed trust registry. Do not embed private keys, public-key trust roots, service-account keys or access tokens in source control.

The callback must query or verify an authoritative state source and return an observation signed with the trusted independent-observer Ed25519 key. The adapter verifies that signature against the independently configured public key; a caller-supplied callback cannot establish trust merely by echoing the proof.

```js
{
  status: 'verified',
  independentlyObserved: true,
  incidentId,
  deviceId,
  buildDigest,
  nonce,
  from: 'LOCKJAW_ENGAGED',
  to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED',
  sourceId: 'independent-observer-or-system-reference',
  observedAt: '2026-12-06T12:00:00.000Z',
  evidenceSha256: '<64 lowercase hex characters>',
  keyId: '<trusted independent-observer key ID>',
  signature: '<Ed25519 signature over the domain-separated observation fields>'
}
```

Invoke `verifyGate04Acceptance` with the exact uploaded proof bytes, expected bindings, trusted keys, Firestore client and the independently implemented `stateTransitionVerifier`. The adapter verifies the canonical inventory and proof before calling the observer. It does not expose a lower-level evidence persistence API; persistence is private to the verified adapter.

## Replay protection and evidence persistence

Firestore is the shared replay ledger. One transaction creates:
- a nonce tombstone scoped to gate + incident + device + build;
- an evidence record containing the exact proof bytes (base64), proof SHA-256, signer key IDs, independent state observation and verifier receipt.

Both writes succeed or neither does. Duplicate and concurrent nonce use is rejected. Grant the service only the minimum permissions required for the transaction. Retain nonce tombstones according to the incident and audit-retention policy; do not enable TTL until that policy is approved.

## Canonical release verification

The five generic signed gate receipts are not sufficient by themselves. Canonical release verification also requires an exported Gate-04 evidence record from the trusted Firestore collection:

```sh
node src/verify-inventory.mjs
node src/verify-inventory.mjs --receipts ./receipts.json --build-digest sha256:<64-hex> --gate04-evidence ./gate04-firestore-record.json
```

The Gate-04 export must contain the evidence-record schema, exact proof bytes and matching proof digest, incident/device/build/nonce bindings, three signer key IDs, and the independently observed state transition with its Ed25519 signature. Set `GACC_GATE04_OBSERVER_KEY_ID` and `GACC_GATE04_OBSERVER_PUBLIC_KEY` from the independently governed trust registry when running canonical receipt verification. Missing or mismatched Gate-04 evidence blocks canonical acceptance.

## Operational controls and limitations

- Keep LOCKJAW engaged throughout recovery verification. A successful receipt does not authorize unlocking.
- This adapter never issues a state-transition command. Any later action requires a separate trusted-leader authorization process.
- Audit the returned evidence record ID and alert on invalid signatures, subject mismatches, replay attempts, observer failures and Firestore errors.
- Unit tests use generated Ed25519 keys and an in-memory Firestore contract fake. They do not prove production trust roots, live Firestore IAM, cross-project access, real incident evidence or a deployed independent observer.
- Production remains NO-GO until real trust roots, a real incident proof, a deployed authoritative observer and live Firestore transaction/IAM verification are supplied.
