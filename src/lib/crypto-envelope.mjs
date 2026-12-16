const MAX_PLAINTEXT_BYTES = 1024 * 1024;
const AES_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_TAG_BITS = 128;

function subtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto SubtleCrypto is required.');
  return subtle;
}

function bytes(value, label) {
  if (!(value instanceof Uint8Array)) throw new TypeError(`${label} must be a Uint8Array.`);
  return value;
}

function encodeBase64Url(value) {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\\+/g, '-').replace(/\\//g, '_');
}

function decodeBase64Url(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError(`${label} must be unpadded base64url.`);
  }
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function validateKeyId(keyId) {
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(keyId)) {
    throw new TypeError('keyId must be a 1-64 character identifier.');
  }
}

function validateAad(aad) {
  if (aad === undefined) return new Uint8Array();
  return bytes(aad, 'aad');
}

async function aesKey(rawKey, usages) {
  bytes(rawKey, 'rawKey');
  if (rawKey.byteLength !== AES_KEY_BYTES) throw new RangeError('AES-256-GCM requires exactly 32 key bytes.');
  return subtleCrypto().importKey('raw', rawKey, { name: 'AES-GCM' }, false, usages);
}

/**
 * Encrypt bounded binary payloads using AES-256-GCM.
 * The caller owns key generation, storage, rotation and keyId lifecycle.
 * A fresh CSPRNG nonce is generated for every invocation.
 */
export async function encryptEnvelope({ plaintext, rawKey, keyId, aad }) {
  bytes(plaintext, 'plaintext');
  validateKeyId(keyId);
  if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) throw new RangeError('Plaintext exceeds the 1 MiB envelope limit.');
  const additionalData = validateAad(aad);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const key = await aesKey(rawKey, ['encrypt']);
  const ciphertext = new Uint8Array(await subtleCrypto().encrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: GCM_TAG_BITS },
    key,
    plaintext,
  ));
  return Object.freeze({
    version: 1,
    algorithm: 'AES-256-GCM',
    keyId,
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(ciphertext),
  });
}

/** Decrypt an envelope only when its algorithm, version, key ID and AAD match. */
export async function decryptEnvelope({ envelope, rawKey, expectedKeyId, aad }) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new TypeError('Invalid crypto envelope.');
  if (envelope.version !== 1 || envelope.algorithm !== 'AES-256-GCM') throw new Error('Unsupported crypto envelope.');
  validateKeyId(envelope.keyId);
  if (expectedKeyId !== undefined && envelope.keyId !== expectedKeyId) throw new Error('Crypto key ID mismatch.');
  const iv = decodeBase64Url(envelope.iv, 'iv');
  const ciphertext = decodeBase64Url(envelope.ciphertext, 'ciphertext');
  if (iv.byteLength !== GCM_IV_BYTES || ciphertext.byteLength < 16 || ciphertext.byteLength > MAX_PLAINTEXT_BYTES + 16) {
    throw new RangeError('Crypto envelope dimensions are invalid.');
  }
  const key = await aesKey(rawKey, ['decrypt']);
  const plaintext = await subtleCrypto().decrypt(
    { name: 'AES-GCM', iv, additionalData: validateAad(aad), tagLength: GCM_TAG_BITS },
    key,
    ciphertext,
  );
  return new Uint8Array(plaintext);
}

/** SHA-256 digest encoded as lowercase hexadecimal. */
export async function sha256Hex(input) {
  bytes(input, 'input');
  const digest = new Uint8Array(await subtleCrypto().digest('SHA-256', input));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Verify an Ed25519 detached signature over the exact supplied bytes.
 * This intentionally does not canonicalize JSON; producers and verifiers must
 * sign/verify the same byte representation.
 */
export async function verifyEd25519({ message, signature, rawPublicKey }) {
  bytes(message, 'message');
  bytes(signature, 'signature');
  bytes(rawPublicKey, 'rawPublicKey');
  if (signature.byteLength !== 64 || rawPublicKey.byteLength !== 32) return false;
  try {
    const key = await subtleCrypto().importKey('raw', rawPublicKey, { name: 'Ed25519' }, false, ['verify']);
    return await subtleCrypto().verify({ name: 'Ed25519' }, key, signature, message);
  } catch {
    return false;
  }
}

export const CRYPTO_LIMITS = Object.freeze({
  maxPlaintextBytes: MAX_PLAINTEXT_BYTES,
  aesKeyBytes: AES_KEY_BYTES,
  gcmIvBytes: GCM_IV_BYTES,
  gcmTagBits: GCM_TAG_BITS,
});
