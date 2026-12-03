import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyInventory } from './verify-inventory.mjs';
import { verifyLockjawRecovery } from './lockjaw-recovery.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error(message); };
const safeCollection = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);

function documentId(value) {
  return sha256(Buffer.from(value));
}

/**
 * Atomically persists the one-time nonce and the signed recovery receipt.
 * firestore must be a trusted Google Cloud Firestore client using ADC/WIF.
 * Both documents are created in one transaction: no accepted receipt can be
 * detached from its replay-protection record.
 */
export async function commitGate04Evidence({ firestore, receipt, nonceCollection = 'gacc_gate04_nonces', evidenceCollection = 'gacc_gate04_evidence' }) {
  if (!firestore || typeof firestore.runTransaction !== 'function' || typeof firestore.collection !== 'function') fail('Authenticated Firestore client is required; acceptance remains NO-GO.');
  if (!safeCollection(nonceCollection) || !safeCollection(evidenceCollection)) fail('Invalid Firestore collection configuration.');
  if (!receipt || receipt.gateId !== 'GACC-GATE-04' || receipt.status !== 'pass' || !receipt.subject?.nonce || !receipt.subject?.incidentId) fail('A verified Gate-04 receipt is required.');

  const scope = ['GACC-GATE-04', receipt.subject.incidentId, receipt.subject.deviceId, receipt.subject.buildDigest].join(':');
  const nonceRef = firestore.collection(nonceCollection).doc(documentId(scope + '\0' + receipt.subject.nonce));
  const evidenceRef = firestore.collection(evidenceCollection).doc(documentId(scope + '\0' + receipt.subject.nonce));
  await firestore.runTransaction(async tx => {
    const existing = await tx.get(nonceRef);
    if (existing.exists) fail('Recovery proof nonce has already been consumed (replay).');
    const evidence = await tx.get(evidenceRef);
    if (evidence.exists) fail('Gate-04 evidence record already exists for this nonce.');
    const record = {
      schema: 'gacc.gate04.evidence-record.v1',
      gateId: receipt.gateId,
      incidentId: receipt.subject.incidentId,
      deviceId: receipt.subject.deviceId,
      buildDigest: receipt.subject.buildDigest,
      nonce: receipt.subject.nonce,
      proofSha256: receipt.recoveryProofSha256,
      decision: receipt.decision,
      signerKeyIds: receipt.signerKeyIds,
      verifiedAt: receipt.verifiedAt,
      receipt
    };
    tx.create(nonceRef, { schema: 'gacc.gate04.nonce.v1', consumedAt: receipt.verifiedAt, expiresAt: receipt.subject.expiresAt, incidentId: receipt.subject.incidentId, deviceId: receipt.subject.deviceId, buildDigest: receipt.subject.buildDigest });
    tx.create(evidenceRef, record);
  });
  return { ...receipt, evidenceRecordId: evidenceRef.id, nonceRecordId: nonceRef.id, evidencePersisted: true };
}

/**
 * Canonical Gate-04 acceptance adapter. It verifies the repository inventory,
 * binds the proof to the exact inventory/repository.json bytes, validates all
 * three Ed25519 attestations, then atomically writes nonce + receipt.
 */
export async function verifyGate04Acceptance({ root = process.cwd(), proofBytes, expected, trustedKeys, firestore, now = Date.now(), maxClockSkewMs = 30000, maxLifetimeMs = 300000, nonceCollection, evidenceCollection }) {
  await verifyInventory(root);
  const manifestBytes = await readFile(path.join(root, 'inventory/repository.json'));
  const manifestDigest = 'sha256:' + sha256(manifestBytes);
  if (!expected || expected.manifestDigest !== manifestDigest) fail('Expected manifest digest does not match the verified canonical repository inventory.');
  if (!firestore) fail('Authenticated Firestore client is required; acceptance remains NO-GO.');

  // Signature and subject validation happen before the transaction. The
  // transaction itself is the only replay-state mutation and commits both
  // the nonce and the resulting receipt atomically.
  const receipt = await verifyLockjawRecovery({
    proofBytes,
    expected,
    trustedKeys,
    nonceStore: { async consume() {} },
    now,
    maxClockSkewMs,
    maxLifetimeMs
  });
  return commitGate04Evidence({ firestore, receipt, nonceCollection, evidenceCollection });
}
