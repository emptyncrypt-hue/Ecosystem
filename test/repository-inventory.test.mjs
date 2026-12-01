import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { verifyInventory } from '../src/verify-inventory.mjs';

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
      gates: ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'].map(id => ({ id, required: true, acceptance: 'evidence' }))
    }));
    await assert.rejects(() => verifyInventory(root), /Invalid or duplicate/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
