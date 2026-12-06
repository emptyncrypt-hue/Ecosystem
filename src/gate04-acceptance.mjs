import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyInventory } from './verify-inventory.mjs';
import { verifyLockjawRecovery } from './lockjaw-recovery.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error(message); };
const safeCollection = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);
const documentId = value => sha256(Buffer.from(value));

const OBSERVATION_DOMAIN = 'GACC-GATE-04-STATE-OBSERVATION-V1';
const observationBytes = observation => Buffer.from(OBSERVATION_DOMAIN + '\\n' + JSON.stringify(Object.fromEntries(
  ['status','independentlyObserved','incidentId','deviceId','buildDigest','nonce','from','to','sourceId','observedAt','evidenceSha256','keyId'].map(key => [key, observation[key]])
)));

function validateStateObservation(observation, expected, subject, trustedKeys) {
  if (!observation || observation.status !== 'verified' || observation.independentlyObserved !== true) {
    fail('An independently observed state-transition result is required; acceptance remains NO-GO.');
  }
  for (const key of ['incidentId', 'deviceId', 'buildDigest', 'nonce']) {
    if (observation[key] !== expected[key]) fail('Independent state observation ' + key + ' mismatch.');
  }
  if (observation.from !== 'LOCKJAW_ENGAGED' || observation.to !== 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED') {
    fail('Independent state observation does not match the permitted transition.');
  }
  if (typeof observation.sourceId !== 'string' || !observation.sourceId.trim()) fail('Independent state observation source ID is required.');
  if (typeof observation.evidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(observation.evidenceSha256)) {
    fail('Independent state observation evidence SHA-256 is required.');
  }
  const observedAt = Date.parse(observation.observedAt);
  if (!Number.isFinite(observedAt) || observedAt > Date.now() + 30000) fail('Independent state observation timestamp is invalid.');
  if (subject.transition?.from !== observation.from || subject.transition?.to !== observation.to) {
    fail('Signed transition claim differs from independently observed state.');
  }
  const observer = trustedKeys?.independentObserver;
  if (!observer || observation.keyId !== observer.keyId || typeof observer.publicKeyPem !== 'string') {
    fail('Independent state observer key ID is not in the trusted registry.');
  }
  let publicKey;
  try { publicKey = createPublicKey(observer.publicKeyPem); }
  catch { fail('Independent state observer public key is invalid.'); }
  if (publicKey.asymmetricKeyType !== 'ed25519') fail('Independent state observer must use Ed25519.');
  if (typeof observation.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(observation.signature)) {
    fail('Independent state observation signature is missing or malformed.');
  }
  const signature = Buffer.from(observation.signature, 'base64');
  if (signature.length !== 64 || !verifySignature(null, observationBytes(observation), publicKey, signature)) {
    fail('Independent state observation signature is invalid.');
  }
  return Object.freeze({ ...observation });
}

/*
 * Intentionally private. No exported persistence primitive accepts a
 * caller-constructed "pass" receipt. The only caller is the verifier below,
 * after signature, subject, and independent-state checks have succeeded.
 */
async function persistVerifiedEvidence({ firestore, receipt, nonceCollection, evidenceCollection }) {
  if (!firestore || typeof firestore.runTransaction !== 'function' || typeof firestore.collection !== 'function') {
    fail('Authenticated Firestore client is required; acceptance remains NO-GO.');
  }
  const nonceName = nonceCollection ?? 'gacc_gate04_nonces';
  const evidenceName = evidenceCollection ?? 'gacc_gate04_evidence';
  if (!safeCollection(nonceName) || !safeCollection(evidenceName)) fail('Invalid Firestore collection configuration.');

  const scope = ['GACC-GATE-04', receipt.subject.incidentId, receipt.subject.deviceId, receipt.subject.buildDigest].join(':');
  const id = documentId(scope + '\\0' + receipt.subject.nonce);
  const nonceRef = firestore.collection(nonceName).doc(id);
  const evidenceRef = firestore.collection(evidenceName).doc(id);
  await firestore.runTransaction(async tx => {
    const existing = await tx.get(nonceRef);
    if (existing.exists) fail('Recovery proof nonce has already been consumed (replay).');
    const evidence = await tx.get(evidenceRef);
    if (evidence.exists) fail('Gate-04 evidence record already exists for this nonce.');
    tx.create(nonceRef, {
      schema: 'gacc.gate04.nonce.v1',
      consumedAt: receipt.verifiedAt,
      expiresAt: receipt.subject.expiresAt,
      incidentId: receipt.subject.incidentId,
      deviceId: receipt.subject.deviceId,
      buildDigest: receipt.subject.buildDigest
    });
    tx.create(evidenceRef, {
      schema: 'gacc.gate04.evidence-record.v1',
      gateId: receipt.gateId,
      status: receipt.status,
      incidentId: receipt.subject.incidentId,
      deviceId: receipt.subject.deviceId,
      buildDigest: receipt.subject.buildDigest,
      nonce: receipt.subject.nonce,
      manifestDigest: receipt.subject.manifestDigest,
      proofSha256: receipt.recoveryProofSha256,
      decision: receipt.decision,
      signerKeyIds: receipt.signerKeyIds,
      stateTransitionObservation: receipt.stateTransitionObservation,
      verifiedAt: receipt.verifiedAt,
      receipt
    });
  });
  return { ...receipt, evidenceRecordId: evidenceRef.id, nonceRecordId: nonceRef.id, evidencePersisted: true };
}

/**
 * Canonical Gate-04 adapter. The caller must supply a stateTransitionVerifier
 * backed by an independent authoritative observer, not by the signed proof
 * itself. Its observation is checked against incident/device/build/nonce and
 * the permitted transition before Firestore persistence.
 */
export async function verifyGate04Acceptance({
  root = process.cwd(), proofBytes, expected, trustedKeys, firestore,
  stateTransitionVerifier, now = Date.now(), maxClockSkewMs = 30000,
  maxLifetimeMs = 300000, nonceCollection, evidenceCollection
}) {
  await verifyInventory(root);
  const manifestBytes = await readFile(path.join(root, 'inventory/repository.json'));
  const manifestDigest = 'sha256:' + sha256(manifestBytes);
  if (!expected || expected.manifestDigest !== manifestDigest) {
    fail('Expected manifest digest does not match the verified canonical repository inventory.');
  }
  if (!firestore) fail('Authenticated Firestore client is required; acceptance remains NO-GO.');
  if (typeof stateTransitionVerifier !== 'function') {
    fail('Independent state-transition verifier is required; acceptance remains NO-GO.');
  }

  const receipt = await verifyLockjawRecovery({
    proofBytes, expected, trustedKeys,
    // Firestore transaction below is the authoritative shared replay ledger.
    nonceStore: { async consume() {} },
    now, maxClockSkewMs, maxLifetimeMs
  });
  const observation = await stateTransitionVerifier({
    expected: { ...expected },
    signedSubject: { ...receipt.subject }
  });
  const stateTransitionObservation = validateStateObservation(observation, expected, receipt.subject, trustedKeys);
  const verifiedReceipt = { ...receipt, stateTransitionObservation };
  return persistVerifiedEvidence({
    firestore, receipt: verifiedReceipt, nonceCollection, evidenceCollection
  });
}

/** Validate an exported Firestore evidence record during canonical release acceptance. */
export async function verifyGate04EvidenceRecord(record, { expectedBuildDigest, expectedManifestDigest }) {
  if (!record || record.schema !== 'gacc.gate04.evidence-record.v1' ||
      record.gateId !== 'GACC-GATE-04' || record.status !== 'pass' ||
      record.decision !== 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' ||
      record.buildDigest !== expectedBuildDigest || record.manifestDigest !== expectedManifestDigest) {
    fail('Missing or mismatched canonical Gate-04 evidence record; acceptance remains NO-GO.');
  }
  if (typeof record.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(record.nonce) ||
      typeof record.incidentId !== 'string' || typeof record.deviceId !== 'string') {
    fail('Gate-04 evidence record has invalid subject bindings.');
  }
  if (!record.receipt || record.receipt.status !== 'pass' ||
      record.receipt.recoveryProofSha256 !== record.proofSha256 ||
      typeof record.proofSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.proofSha256)) {
    fail('Gate-04 evidence record proof digest is invalid.');
  }
  const proofBytes = Buffer.from(record.receipt.recoveryProofBase64 ?? '', 'base64');
  if (!proofBytes.length || sha256(proofBytes) !== record.proofSha256) {
    fail('Gate-04 evidence record does not contain the exact proof bytes.');
  }
  const observation = record.stateTransitionObservation;
  if (!observation || observation.status !== 'verified' || observation.independentlyObserved !== true ||
      observation.incidentId !== record.incidentId || observation.deviceId !== record.deviceId ||
      observation.buildDigest !== record.buildDigest || observation.nonce !== record.nonce ||
      observation.from !== 'LOCKJAW_ENGAGED' ||
      observation.to !== 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' ||
      typeof observation.sourceId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(observation.evidenceSha256 ?? '')) {
    fail('Gate-04 independent state-transition evidence is missing or mismatched.');
  }
  if (!record.signerKeyIds?.recovery || !record.signerKeyIds?.trustedLeader ||
      !record.signerKeyIds?.independentObserver) {
    fail('Gate-04 signer identities are incomplete.');
  }
  return { ok: true, gateId: 'GACC-GATE-04', incidentId: record.incidentId, proofSha256: record.proofSha256 };
}
