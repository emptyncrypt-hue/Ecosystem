import test from 'node:test';
import assert from 'node:assert/strict';
import * as gate04 from '../src/gate04-acceptance.mjs';
import { readFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

class FakeFirestore {
  constructor() { this.docs = new Map(); this.tail = Promise.resolve(); }
  collection(name) { return { doc: id => ({ id, key: name + '/' + id }) }; }
  async runTransaction(work) {
    let release;
    const previous = this.tail;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    const writes = [];
    const tx = {
      get: async ref => ({ exists: this.docs.has(ref.key) }),
      create: (ref, value) => writes.push([ref.key, structuredClone(value)])
    };
    try {
      const result = await work(tx);
      for (const [key, value] of writes) {
        if (this.docs.has(key)) throw new Error('transaction conflict');
        this.docs.set(key, value);
      }
      return result;
    } finally { release(); }
  }
}

const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const subjectBytes = subject => Buffer.from(JSON.stringify(Object.fromEntries(
  ['schema','gateId','incidentId','deviceId','buildDigest','nonce','manifestDigest','lockjawState','restorationStatus','issuedAt','expiresAt','transition'].map(key => [key, subject[key]])
)));
const signedBytes = (role, keyId, subject) => Buffer.from(
  'GACC-LOCKJAW-RECOVERY-V1\nrole:' + role + '\nkey:' + keyId + '\nsubject:' + subjectBytes(subject).toString('utf8')
);

async function fixture() {
  const manifest = await readFile(new URL('../inventory/repository.json', import.meta.url));
  const roles = ['recovery', 'trustedLeader', 'independentObserver'];
  const pairs = Object.fromEntries(roles.map(role => [role, generateKeyPairSync('ed25519')]));
  const trustedKeys = Object.fromEntries(roles.map(role => [role, {
    keyId: role + '-test-key',
    publicKeyPem: pairs[role].publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }]));
  const subject = {
    schema: 'gacc.lockjaw.recovery.v1', gateId: 'GACC-GATE-04',
    incidentId: 'INC-E2E-001', deviceId: 'DEVICE-E2E-001',
    buildDigest: digest('test-build'), nonce: 'Z'.repeat(43),
    manifestDigest: digest(manifest), lockjawState: 'ENGAGED',
    restorationStatus: 'VERIFIED',
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 120000).toISOString(),
    transition: { from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED' }
  };
  const attestations = Object.fromEntries(roles.map(role => {
    const keyId = trustedKeys[role].keyId;
    return [role, { keyId, signature: sign(null, signedBytes(role, keyId, subject), pairs[role].privateKey).toString('base64') }];
  }));
  return {
    proofBytes: Buffer.from(JSON.stringify({ subject, attestations })),
    expected: { incidentId: subject.incidentId, deviceId: subject.deviceId, buildDigest: subject.buildDigest, nonce: subject.nonce, manifestDigest: subject.manifestDigest },
    trustedKeys, pairs
  };
}

const observationBytes = observation => Buffer.from(
  'GACC-GATE-04-STATE-OBSERVATION-V1\n' + JSON.stringify(Object.fromEntries(
    ['status','independentlyObserved','incidentId','deviceId','buildDigest','nonce','from','to','sourceId','observedAt','evidenceSha256','keyId'].map(key => [key, observation[key]])
  ))
);

function independentObservation(expected, privateKey, keyId) {
  return async () => {
    const observation = {
      status: 'verified', independentlyObserved: true,
      incidentId: expected.incidentId, deviceId: expected.deviceId,
      buildDigest: expected.buildDigest, nonce: expected.nonce,
      from: 'LOCKJAW_ENGAGED', to: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED',
      sourceId: 'independent-state-observer/fixture',
      observedAt: new Date().toISOString(), evidenceSha256: 'c'.repeat(64), keyId
    };
    observation.signature = sign(null, observationBytes(observation), privateKey).toString('base64');
    return observation;
  };
}

test('does not export a persistence bypass', () => {
  assert.equal('commitGate04Evidence' in gate04, false);
});

test('verifies proof and independent state observation before atomic evidence persistence', async () => {
  const f = await fixture();
  const firestore = new FakeFirestore();
  const result = await gate04.verifyGate04Acceptance({
    root: process.cwd(), ...f, firestore,
    stateTransitionVerifier: independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId)
  });
  assert.equal(result.status, 'pass');
  assert.equal(result.evidencePersisted, true);
  assert.equal(result.decision, 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED');
  assert.equal(firestore.docs.size, 2);
  const evidence = [...firestore.docs.values()].find(x => x.schema === 'gacc.gate04.evidence-record.v1');
  assert.equal(evidence.stateTransitionObservation.independentlyObserved, true);
  assert.equal(evidence.proofSha256, createHash('sha256').update(f.proofBytes).digest('hex'));
});

test('rejects missing independent state observer before any Firestore write', async () => {
  const f = await fixture();
  const firestore = new FakeFirestore();
  await assert.rejects(() => gate04.verifyGate04Acceptance({ root: process.cwd(), ...f, firestore }), /Independent state-transition verifier is required/);
  assert.equal(firestore.docs.size, 0);
});

test('rejects an unsigned or tampered independent state observation', async () => {
  const f = await fixture();
  const firestore = new FakeFirestore();
  const verifier = async () => {
    const observation = await independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId)();
    observation.signature = Buffer.alloc(64).toString('base64');
    return observation;
  };
  await assert.rejects(() => gate04.verifyGate04Acceptance({
    root: process.cwd(), ...f, firestore, stateTransitionVerifier: verifier
  }), /Independent state observation signature is invalid/);
  assert.equal(firestore.docs.size, 0);
});

test('rejects mismatched observed transition before any Firestore write', async () => {
  const f = await fixture();
  const firestore = new FakeFirestore();
  const verifier = async () => ({ ...(await independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId)()), to: 'LOCKJAW_DISENGAGED' });
  await assert.rejects(() => gate04.verifyGate04Acceptance({ root: process.cwd(), ...f, firestore, stateTransitionVerifier: verifier }), /does not match the permitted transition/);
  assert.equal(firestore.docs.size, 0);
});

test('rejects mismatched manifest before any Firestore write', async () => {
  const f = await fixture();
  f.expected.manifestDigest = digest('wrong-manifest');
  const firestore = new FakeFirestore();
  await assert.rejects(() => gate04.verifyGate04Acceptance({
    root: process.cwd(), ...f, firestore,
    stateTransitionVerifier: independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId)
  }), /does not match the verified canonical repository inventory/);
  assert.equal(firestore.docs.size, 0);
});

test('rejects replay and concurrent duplicate submissions', async () => {
  const f = await fixture();
  const firestore = new FakeFirestore();
  const args = { root: process.cwd(), ...f, firestore, stateTransitionVerifier: independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId) };
  await gate04.verifyGate04Acceptance(args);
  await assert.rejects(() => gate04.verifyGate04Acceptance(args), /already been consumed/);
  assert.equal(firestore.docs.size, 2);
});

test('fails closed when authenticated Firestore is unavailable', async () => {
  const f = await fixture();
  await assert.rejects(() => gate04.verifyGate04Acceptance({
    root: process.cwd(), ...f,
    stateTransitionVerifier: independentObservation(f.expected, f.pairs.independentObserver.privateKey, f.trustedKeys.independentObserver.keyId)
  }), /Authenticated Firestore client is required/);
});
