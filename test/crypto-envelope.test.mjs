import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CRYPTO_LIMITS,
  decryptEnvelope,
  encryptEnvelope,
  sha256Hex,
  verifyEd25519,
} from '../src/lib/crypto-envelope.mjs';

const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
const aad = new TextEncoder().encode('dunesub-axiom:event:v1');
const plaintext = new TextEncoder().encode('integrity-protected payload');

test('AES-256-GCM envelope round-trips with authenticated context', async () => {
  const envelope = await encryptEnvelope({ plaintext, rawKey: key, keyId: 'axiom-dek-v1', aad });
  assert.equal(envelope.algorithm, 'AES-256-GCM');
  assert.equal(envelope.version, 1);
  assert.deepEqual(await decryptEnvelope({ envelope, rawKey: key, expectedKeyId: 'axiom-dek-v1', aad }), plaintext);
});

test('AES-GCM rejects ciphertext, AAD and key-ID tampering', async () => {
  const envelope = await encryptEnvelope({ plaintext, rawKey: key, keyId: 'axiom-dek-v1', aad });
  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext[0] === 'A' ? 'B' : 'A'}${envelope.ciphertext.slice(1)}` };
  await assert.rejects(() => decryptEnvelope({ envelope: tampered, rawKey: key, aad }));
  await assert.rejects(() => decryptEnvelope({ envelope, rawKey: key, aad: new TextEncoder().encode('wrong-context') }));
  await assert.rejects(() => decryptEnvelope({ envelope, rawKey: key, expectedKeyId: 'retired-key', aad }), /key ID mismatch/);
});

test('AES-GCM enforces key sizes, payload bounds and envelope structure', async () => {
  await assert.rejects(() => encryptEnvelope({ plaintext, rawKey: new Uint8Array(16), keyId: 'k1' }), /32 key bytes/);
  await assert.rejects(() => encryptEnvelope({ plaintext: new Uint8Array(CRYPTO_LIMITS.maxPlaintextBytes + 1), rawKey: key, keyId: 'k1' }), /1 MiB/);
  await assert.rejects(() => decryptEnvelope({ envelope: { version: 2, algorithm: 'AES-256-GCM', keyId: 'k1', iv: 'AA', ciphertext: 'AA' }, rawKey: key }));
});

test('fresh encryption uses a distinct nonce for repeated inputs', async () => {
  const first = await encryptEnvelope({ plaintext, rawKey: key, keyId: 'k1' });
  const second = await encryptEnvelope({ plaintext, rawKey: key, keyId: 'k1' });
  assert.notEqual(first.iv, second.iv);
});

test('SHA-256 digest is deterministic and standards-compatible', async () => {
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('Ed25519 verifies exact signed bytes and rejects altered messages', async () => {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const message = new TextEncoder().encode('manifest:sha256:example');
  const signature = new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, message));
  const rawPublicKey = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', pair.publicKey));
  assert.equal(await verifyEd25519({ message, signature, rawPublicKey }), true);
  assert.equal(await verifyEd25519({ message: new TextEncoder().encode('manifest:tampered'), signature, rawPublicKey }), false);
  assert.equal(await verifyEd25519({ message, signature: new Uint8Array(63), rawPublicKey }), false);
});
