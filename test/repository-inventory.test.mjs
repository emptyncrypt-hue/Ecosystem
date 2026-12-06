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
      gates: ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'].map(id => ({ id, required: true, acceptance: 'evidence' })),
      gate04: { id: 'GACC-GATE-04', required: true, signatureAlgorithm: 'Ed25519', requiredAttestations: ['recovery','trustedLeader','independentObserver'], independentStateObservation: true, lockjawState: 'ENGAGED', allowedTransition: { from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' } }
    }));
    assert.deepEqual(await verifyInventory(root), { ok: true, artifactsVerified: 1, gatesDefined: 5, gate04Required: true });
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
      gates: ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'].map(id => ({ id, required: true, acceptance: 'evidence' })),
      gate04: { id: 'GACC-GATE-04', required: true, signatureAlgorithm: 'Ed25519', requiredAttestations: ['recovery','trustedLeader','independentObserver'], independentStateObservation: true, lockjawState: 'ENGAGED', allowedTransition: { from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' } }
    }));
    await assert.rejects(() => verifyInventory(root), /Invalid or duplicate/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('five signed Ed25519 gate receipts are unique and bound to source and build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ecosystem-receipts-'));
  const previousKey = process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY;
  const previousObserverKey = process.env.GACC_GATE04_OBSERVER_PUBLIC_KEY;
  const previousObserverKeyId = process.env.GACC_GATE04_OBSERVER_KEY_ID;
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
      gates: gateIds.map(id => ({ id, required: true, acceptance: 'evidence' })),
      gate04: { id: 'GACC-GATE-04', required: true, signatureAlgorithm: 'Ed25519', requiredAttestations: ['recovery','trustedLeader','independentObserver'], independentStateObservation: true, lockjawState: 'ENGAGED', allowedTransition: { from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' } }
    };
    await writeFile(path.join(root, 'inventory/acceptance-gates.json'), JSON.stringify(policy));
    const inventoryBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, algorithm: 'sha256', artifacts: [] }));
    await writeFile(path.join(root, 'inventory/repository.json'), inventoryBytes);
    const subjectSha256 = createHash('sha256').update(inventoryBytes).digest('hex');
    const buildDigest = 'sha256:' + 'a'.repeat(64);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const observerPair = generateKeyPairSync('ed25519');
    const observerKeyId = 'observer-test-key';
    process.env.GACC_GATE04_OBSERVER_PUBLIC_KEY = observerPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    process.env.GACC_GATE04_OBSERVER_KEY_ID = observerKeyId;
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
    const proofBytes = Buffer.from('synthetic-gate04-proof');
    const proofSha256 = createHash('sha256').update(proofBytes).digest('hex');
    const gate04Record = {
      schema: 'gacc.gate04.evidence-record.v1', gateId: 'GACC-GATE-04', status: 'pass',
      incidentId: 'INC-TEST', deviceId: 'DEVICE-TEST', buildDigest, nonce: 'N'.repeat(43),
      manifestDigest: 'sha256:' + subjectSha256, proofSha256, decision: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED',
      signerKeyIds: { recovery: 'r', trustedLeader: 'l', independentObserver: observerKeyId },
      receipt: { status: 'pass', decision: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED', subject: { incidentId: 'INC-TEST', deviceId: 'DEVICE-TEST', buildDigest, nonce: 'N'.repeat(43), manifestDigest: 'sha256:' + subjectSha256 }, signerKeyIds: { recovery: 'r', trustedLeader: 'l', independentObserver: observerKeyId }, recoveryProofSha256: proofSha256, recoveryProofBase64: proofBytes.toString('base64') },
      stateTransitionObservation: (() => {
        const observation = { status: 'verified', independentlyObserved: true, incidentId: 'INC-TEST', deviceId: 'DEVICE-TEST', buildDigest, nonce: 'N'.repeat(43), from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED', sourceId: 'test-observer', observedAt: new Date().toISOString(), evidenceSha256: 'c'.repeat(64), keyId: observerKeyId };
        const payload = Buffer.from('GACC-GATE-04-STATE-OBSERVATION-V1\n' + JSON.stringify(Object.fromEntries(['status','independentlyObserved','incidentId','deviceId','buildDigest','nonce','from','to','sourceId','observedAt','evidenceSha256','keyId'].map(key => [key, observation[key]]))));
        observation.signature = sign(null, payload, observerPair.privateKey).toString('base64');
        return observation;
      })()
    };
    const gate04Path = path.join(root, 'gate04-evidence.json');
    await writeFile(gate04Path, JSON.stringify(gate04Record));
    assert.deepEqual(await verifyReceipts(root, receiptsPath, buildDigest, gate04Path), {
      ok: true, gatesPassed: 5,
      gate04: { ok: true, gateId: 'GACC-GATE-04', incidentId: 'INC-TEST', proofSha256 },
      buildDigest
    });
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest), /--gate04-evidence Firestore export is missing/);
    const tamperedGate04 = structuredClone(gate04Record);
    tamperedGate04.stateTransitionObservation.signature = Buffer.alloc(64).toString('base64');
    await writeFile(gate04Path, JSON.stringify(tamperedGate04));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest, gate04Path), /state-observation signature is invalid/);
    await writeFile(gate04Path, JSON.stringify(gate04Record));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, 'sha256:' + 'b'.repeat(64), gate04Path), /does not match/);
    await writeFile(receiptsPath, JSON.stringify(receipts.slice(0, 4)));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest, gate04Path), /Missing required gate receipts/);
    receipts[0].signature = Buffer.alloc(64).toString('base64');
    await writeFile(receiptsPath, JSON.stringify(receipts));
    await assert.rejects(() => verifyReceipts(root, receiptsPath, buildDigest, gate04Path), /signature is invalid/);
  } finally {
    if (previousKey === undefined) delete process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY;
    else process.env.GACC_TRUSTED_ED25519_PUBLIC_KEY = previousKey;
    if (previousObserverKey === undefined) delete process.env.GACC_GATE04_OBSERVER_PUBLIC_KEY;
    else process.env.GACC_GATE04_OBSERVER_PUBLIC_KEY = previousObserverKey;
    if (previousObserverKeyId === undefined) delete process.env.GACC_GATE04_OBSERVER_KEY_ID;
    else process.env.GACC_GATE04_OBSERVER_KEY_ID = previousObserverKeyId;
    await rm(root, { recursive: true, force: true });
  }
});
