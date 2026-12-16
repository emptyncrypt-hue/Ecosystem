# Additive cryptographic primitives

This module is an opt-in library; it is not wired into any live route, webhook,
Worker entry point, DNS record, deployment workflow, or production secret.

## Algorithms

- AES-256-GCM for bounded payload confidentiality and authenticated integrity.
- 96-bit CSPRNG-generated nonce per encryption and 128-bit authentication tag.
- Caller-supplied additional authenticated data (AAD) to bind ciphertext to
  event type, tenant, schema version, or other trusted context.
- SHA-256 for content digests.
- Ed25519 for detached signature verification over exact message bytes.

The implementation uses the platform Web Crypto API, which is available in
Cloudflare Workers and supported Node.js runtimes. See
https://developers.cloudflare.com/workers/runtime-apis/web-crypto/ .

## Key lifecycle requirements

The module deliberately does not generate, persist, export, rotate, or destroy
production keys. Provision independent 256-bit data-encryption keys using an
approved secret manager or KMS/HSM. Never commit raw keys to Git, Wrangler
configuration, build artifacts, or logs. Store a non-secret key identifier in
each envelope and retain retired decryption keys only for the approved
migration/retention window.

The caller must enforce key-use/volume limits and rotate before cryptographic
usage limits are approached. Never reuse a nonce with the same AES-GCM key.
For high-volume distributed encryption, use a centrally coordinated nonce
strategy or a reviewed KMS-backed envelope-encryption design rather than
assuming random nonce collisions are impossible.

## Integration rules

- Keep webhook authentication separate from payload encryption. Continue to
  verify provider signatures over the exact raw request body before parsing.
- Add event IDs, timestamps, issuer and schema version to authenticated context.
- Enforce idempotency/replay protection in durable storage; cryptography alone
  does not prevent replay.
- Ed25519 verification accepts the exact signed bytes. Define and version a
  canonical serialization before signing structured JSON.
- Do not use custom ciphers, ECB, MD5, SHA-1, or unauthenticated encryption.

## Rollout

Run the new unit tests and full repository checks in CI. Integrate first into a
non-production test consumer, compare behavior, then deploy behind an explicit
feature flag. Do not change existing routes or bindings as part of this module
addition. OWASP guidance:
https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html
