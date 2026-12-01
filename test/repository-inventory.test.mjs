import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { verifyInventory, verifyReceipts } from '../src/verify-inventory.mjs';

test('inventory verifies pinned SHA-256 artifacts and five mandatory gates', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecosystem-inventory-'));
  try {
    await mkdir(path.join(root, 'inventory'));
    await mkdir(path.join(root, 'src'));
    await mkdir(path.join(root, 'docs'));
    const bytes = Buffer.from('trusted source');
    const digest = createHash('sha256').update(bytes).digest('hex');
    await writeFile(path.join(root, 'src/example.txt'), bytes);
    await writeFile(path.join(root, 'docs/source_manifest.json'), JSON.stringify({
      schema_version: 1, target_repository: 'emptyncrypt-hue/Ecosystem',
      source_files: [{ path: 'src/example.txt', sha256: digest }]
    }));
    await writeFile(path.join(root, 'inventory/repository.json'), JSON.stringify({
      schemaVersion: 1, algorithm: 'sha256', sourceManifest: 'docs/source_manifest.json',
      artifacts: [{ path: 'src/example.txt', sha256: digest }]
    }));
    await writeFile(path.join(root, 'inventory/acceptance-gates.json'), JSON.stringify({
      schemaVersion: 1, signatureAlgorithm: 'Ed25519',
      trustedPublicKeyEnv: 'GACC_TRUSTED_ED25519_PUBLIC_KEY',
      receiptSchema: {
        required: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest','signature'],
        signedFields: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest']
      },
      gates: ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'].map(id => ({ id, required: true, acceptance: 'evidence' }))
    }));
    assert.deepEqual(await verifyInventory(root), { ok: true, artifactsVerified: 1, gatesDefined: 5 });
    await writeFile(path.join(root, 'src/example.txt'), 'tampered');
    await assert.rejects(() => verifyInventory(root), /SHA-256 integrity mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('inventory rejects path traversal and duplicate entries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecosystem-inventory-'));
  try {
    await mkdir(path.join(root, 'inventory'));
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'docs/source_manifest.json'), JSON.stringify({
      schema_version: 1, target_repository: 'emptyncrypt-hue/Ecosystem', source_files: []
    }));
    await writeFile(path.join(root, 'inventory/repository.json'), JSON.stringify({
      schemaVersion: 1, algorithm: 'sha256', sourceManifest: 'docs/source_manifest.json',
      artifacts: [{ path: '../escape', sha256: '0'.repeat(64) }]
    }));
    await writeFile(path.join(root, 'inventory/acceptance-gates.json'), JSON.stringify({
      schemaVersion: 1, signatureAlgorithm: 'Ed25519',
      trustedPublicKeyEnv: 'GACC_TRUSTED_ED25519_PUBLIC_KEY',
      receiptSchema: {
        required: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest','signature'],
        signedFields: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest']
      },
      gates: ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'].map(id => ({ id, required: true, acceptance: 'evidence' }))
    }));
    await assert.rejects(() => verifyInventory(root), /Invalid or duplicate/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('five signed Ed25519 gate receipts are unique and bound to source and build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecosystem-receipts-'));
  const previousKey = process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY;
  try {
    await mkdir(path.join(root, 'inventory'));
    const gateIds = ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'];
    const policy = {
      schemaVersion: 1,
      signatureAlgorithm: 'Ed25519',
      trustedPublicKeyEnv: 'GACC_TRUSTED_ED25519_PUBLIC_KEY',
      receiptSchema: {
        required: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest','signature'],
        signedFields: ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest']
      },
      gates: gateIds.map(id => ({ id, required: true, acceptance: 'evidence' }))
    };
    await writeFile(path.join(root, 'inventory/acceptance-gates.json'), JSON.stringify(policy));
    const inventoryBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, algorithm: 'sha256', artifacts: [] }));
    await writeFile(path.join(root, 'inventory/repository.json'), inventoryBytes);
    const subjectSha256 = createHash('sha256').update(inventoryBytes).digest('hex');
    const buildDigest = 'sha256:' + 'a'.repeat(64);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const issuedAt = new Date(Date.now() - 30_000).toISOString();
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const receipts = gateIds.map(gateId => {
      const receipt = { schemaVersion: 1, gateId, status: 'pass', subjectSha256, issuedAt, expiresAt, buildDigest };
      const signed = JSON.stringify(Object.fromEntries(Object.keys(receipt).sort().map(key => [key, receipt[key]])));
      return { ...receipt, signature: sign(null, Buffer.from(signed), privateKey).toString('base64') };
    });
    const receiptsPath = path.join(root, 'receipts.json');
    await writeFile(receiptsPath, JSON.stringify(receipts));
    assert.deepEqual(await verifyReceipts(root, receiptsPath, buildDigest), { ok: true, gatesPassed: 5, buildDigest });
    await assert.rejects(() => verifyReceipts(root, receiptsPath, 'sha256:' + 'b'.repeat(64)), /does not match/);
    await writeFile(receiptsPath, JSON.stringify(receipts.slice(0, 4)));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest), /Missing required gate receipts/);
    receipts[0].signature = Buffer.alloc(64).toString('base64');
    await writeFile(receiptsPath, JSON.stringify(receipts));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest), /signature is invalid/);
  } finally {
    if (previousKey === undefined) delete process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY;
    else process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY = previousKey;
    await rm(root, { recursive: true, force: true });
  }
});
