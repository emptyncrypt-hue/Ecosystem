#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import path from 'node:path';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(Object.fromEntries(Object.keys(value).filter(k => k !== 'signature').sort().map(k => [k, value[k]])));
const fail = message => { throw new Error(message); };

function validateGate04Record(record, expectedBuildDigest, expectedManifestDigest) {
  if (!record || record.schema !== 'gacc.gate04.evidence-record.v1' ||
      record.gateId !== 'GACC-GATE-04' || record.status !== 'pass' ||
      record.decision !== 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' ||
      record.buildDigest !== expectedBuildDigest || record.manifestDigest !== expectedManifestDigest) {
    fail('Missing or mismatched canonical Gate-04 evidence record; acceptance remains NO-GO.');
  }
  if (typeof record.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(record.nonce) ||
      typeof record.incidentId !== 'string' || !record.incidentId ||
      typeof record.deviceId !== 'string' || !record.deviceId) {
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
  const subject = record.receipt.subject;
  if (!subject || subject.incidentId !== record.incidentId || subject.deviceId !== record.deviceId ||
      subject.buildDigest !== record.buildDigest || subject.nonce !== record.nonce ||
      subject.manifestDigest !== record.manifestDigest || record.receipt.decision !== record.decision ||
      record.receipt.signerKeyIds?.recovery !== record.signerKeyIds?.recovery ||
      record.receipt.signerKeyIds?.trustedLeader !== record.signerKeyIds?.trustedLeader ||
      record.receipt.signerKeyIds?.independentObserver !== record.signerKeyIds?.independentObserver) {
    fail('Gate-04 receipt subject or signer bindings differ from the evidence record.');
  }
  const observation = record.stateTransitionObservation;
  if (!observation || observation.status !== 'verified' || observation.independentlyObserved !== true ||
      observation.incidentId !== record.incidentId || observation.deviceId !== record.deviceId ||
      observation.buildDigest !== record.buildDigest || observation.nonce !== record.nonce ||
      observation.from !== 'LOCKJAW_ENGAGED' ||
      observation.to !== 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' ||
      typeof observation.sourceId !== 'string' || !observation.sourceId ||
      !/^[a-f0-9]{64}$/.test(observation.evidenceSha256 ?? '')) {
    fail('Gate-04 independent state-transition evidence is missing or mismatched.');
  }
  const observerKeyId = process.env.GACC_GATE04_OBSERVER_KEY_ID;
  const observerPem = process.env.GACC_GATE04_OBSERVER_PUBLIC_KEY;
  if (!observerKeyId || observation.keyId !== observerKeyId || record.signerKeyIds?.independentObserver !== observerKeyId || !observerPem) {
    fail('Trusted Gate-04 independent-observer key is not configured; acceptance remains NO-GO.');
  }
  let observerKey;
  try { observerKey = createPublicKey(observerPem); }
  catch { fail('Trusted Gate-04 independent-observer public key is invalid.'); }
  if (observerKey.asymmetricKeyType !== 'ed25519') fail('Gate-04 independent-observer key must be Ed25519.');
  const observationPayload = Buffer.from('GACC-GATE-04-STATE-OBSERVATION-V1\n' + JSON.stringify(Object.fromEntries(
    ['status','independentlyObserved','incidentId','deviceId','buildDigest','nonce','from','to','sourceId','observedAt','evidenceSha256','keyId'].map(key => [key, observation[key]])
  )));
  const observedAt = Date.parse(observation.observedAt);
  if (!Number.isFinite(observedAt) || observedAt > Date.now() + 30000) fail('Gate-04 observer timestamp is invalid.');
  const observationSignature = Buffer.from(observation.signature ?? '', 'base64');
  if (observationSignature.length !== 64 || !verifySignature(null, observationPayload, observerKey, observationSignature)) {
    fail('Gate-04 independent state-observation signature is invalid.');
  }
  for (const role of ['recovery', 'trustedLeader', 'independentObserver']) {
    if (typeof record.signerKeyIds?.[role] !== 'string' || !record.signerKeyIds[role]) {
      fail('Gate-04 signer identities are incomplete.');
    }
  }
  return { ok: true, gateId: 'GACC-GATE-04', incidentId: record.incidentId, proofSha256: record.proofSha256 };
}

export async function verifyInventory(root = process.cwd()) {
  const inventory = JSON.parse(await readFile(path.join(root, 'inventory/repository.json'), 'utf8'));
  const gates = JSON.parse(await readFile(path.join(root, 'inventory/acceptance-gates.json'), 'utf8'));
  const safePath = value => typeof value === 'string' && value.length > 0 && !path.isAbsolute(value) && !value.includes('\\') && !value.includes('\0') && !value.split('/').includes('..');
  if (inventory.schemaVersion !== 1 || inventory.algorithm !== 'sha256' || !Array.isArray(inventory.artifacts) || inventory.artifacts.length === 0 || !safePath(inventory.sourceManifest)) fail('Invalid repository inventory schema.');
  const sourceManifest = JSON.parse(await readFile(path.join(root, inventory.sourceManifest), 'utf8'));
  if (sourceManifest.schema_version !== 1 || sourceManifest.target_repository !== 'emptyncrypt-hue/Ecosystem' || !Array.isArray(sourceManifest.source_files)) fail('Invalid source manifest schema.');
  const expectedGates = ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'];
  const requiredReceiptFields = ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest','signature'];
  const signedReceiptFields = ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest'];
  const gate04 = gates.gate04;
  const validGate04 = gate04?.id === 'GACC-GATE-04' && gate04.required === true &&
    gate04.signatureAlgorithm === 'Ed25519' &&
    JSON.stringify(gate04.requiredAttestations) === JSON.stringify(['recovery','trustedLeader','independentObserver']) &&
    gate04.independentStateObservation === true &&
    gate04.lockjawState === 'ENGAGED' &&
    gate04.allowedTransition?.from === 'LOCKJAW_ENGAGED' &&
    gate04.allowedTransition?.to === 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED';
  if (gates.schemaVersion !== 1 || gates.signatureAlgorithm !== 'Ed25519' || gates.trustedPublicKeyEnv !== 'GACC_TRUSTED_ED25519_PUBLIC_KEY' || JSON.stringify(gates.receiptSchema?.required) !== JSON.stringify(requiredReceiptFields) || JSON.stringify(gates.receiptSchema?.signedFields) !== JSON.stringify(signedReceiptFields) || !Array.isArray(gates.gates) || gates.gates.length !== expectedGates.length || new Set(gates.gates.map(g => g.id)).size !== expectedGates.length || expectedGates.some(id => !gates.gates.some(g => g.id === id && g.required === true && typeof g.acceptance === 'string' && g.acceptance.length > 0)) || !validGate04) fail('Invalid fail-closed acceptance-gate policy.');
  const seen = new Set();
  for (const item of inventory.artifacts) {
    if (!item || !safePath(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256) || seen.has(item.path)) fail('Invalid or duplicate inventory artifact entry.');
    const sourceItem = sourceManifest.source_files.find(entry => entry && entry.path === item.path);
    if (!sourceItem || sourceItem.sha256 !== item.sha256) fail('Inventory/source-manifest mismatch: ' + item.path);
    seen.add(item.path);
    const bytes = await readFile(path.join(root, item.path));
    const actualDigest = sha256(bytes);
    if (actualDigest !== item.sha256) fail('SHA-256 integrity mismatch: ' + item.path + ' (expected ' + item.sha256 + ', actual ' + actualDigest + ')');
  }
  return { ok: true, artifactsVerified: seen.size, gatesDefined: gates.gates.length, gate04Required: true };
}

export async function verifyReceipts(root, receiptsPath, expectedBuildDigest, gate04EvidencePath) {
  const gates = JSON.parse(await readFile(path.join(root, 'inventory/acceptance-gates.json'), 'utf8'));
  const receipts = JSON.parse(await readFile(receiptsPath, 'utf8'));
  if (!Array.isArray(receipts)) fail('Gate receipts must be a JSON array.');
  const pem = process.env[gates.trustedPublicKeyEnv];
  if (!pem) fail('Trusted Ed25519 public key is not configured; acceptance remains NO-GO.');
  const key = createPublicKey(pem);
  const required = new Set(gates.gates.filter(g => g.required).map(g => g.id));
  const subjectSha256 = sha256(await readFile(path.join(root, 'inventory/repository.json')));
  const now = Date.now();
  for (const receipt of receipts) {
    if (receipt.schemaVersion !== 1 || !required.has(receipt.gateId) || receipt.status !== 'pass' || receipt.subjectSha256 !== subjectSha256 || receipt.buildDigest !== expectedBuildDigest || typeof receipt.signature !== 'string') fail('Gate receipt does not match the candidate subject/build or is not passing.');
    const issued = Date.parse(receipt.issuedAt), expires = Date.parse(receipt.expiresAt);
    if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now || expires <= now || expires <= issued) fail('Gate receipt is expired or has invalid timestamps.');
    const signature = Buffer.from(receipt.signature, 'base64');
    if (signature.length !== 64 || !verifySignature(null, Buffer.from(canonical(receipt)), key, signature)) fail('Gate receipt signature is invalid.');
    required.delete(receipt.gateId);
  }
  if (required.size) fail('Missing required gate receipts: ' + [...required].join(', '));
  if (!gate04EvidencePath) fail('Required --gate04-evidence Firestore export is missing; canonical acceptance remains NO-GO.');
  const gate04Record = JSON.parse(await readFile(gate04EvidencePath, 'utf8'));
  const gate04 = validateGate04Record(gate04Record, expectedBuildDigest, 'sha256:' + subjectSha256);
  return { ok: true, gatesPassed: gates.gates.length, gate04, buildDigest: expectedBuildDigest };
}

async function main(args) {
  const root = process.cwd();
  const receiptsIndex = args.indexOf('--receipts');
  const buildIndex = args.indexOf('--build-digest');
  const gate04Index = args.indexOf('--gate04-evidence');
  const base = await verifyInventory(root);
  if (receiptsIndex >= 0) {
    if (!args[receiptsIndex + 1] || buildIndex < 0 || !args[buildIndex + 1] || gate04Index < 0 || !args[gate04Index + 1]) {
      fail('Both --receipts, --build-digest, and --gate04-evidence are required for canonical acceptance.');
    }
    console.log(JSON.stringify(await verifyReceipts(root, args[receiptsIndex + 1], args[buildIndex + 1], args[gate04Index + 1])));
  } else {
    console.log(JSON.stringify(base));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
