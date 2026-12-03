import test from 'node:test';
import assert from 'node:assert/strict';
import { commitGate04Evidence } from '../src/gate04-acceptance.mjs';

class FakeFirestore {
  constructor() { this.docs = new Map(); this.tail = Promise.resolve(); }
  collection(name) {
    return { doc: id => ({ id, key: name + '/' + id }) };
  }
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

function receipt() {
  return {
    schema: 'gacc.gate04.receipt.v1',
    gateId: 'GACC-GATE-04',
    status: 'pass',
    decision: 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED',
    subject: {
      incidentId: 'INC-001', deviceId: 'DEVICE-001',
      buildDigest: 'sha256:' + 'a'.repeat(64), nonce: 'N'.repeat(43),
      expiresAt: '2026-12-03T17:00:00.000Z'
    },
    recoveryProofSha256: 'b'.repeat(64),
    signerKeyIds: { recovery: 'r1', trustedLeader: 'l1', independentObserver: 'o1' },
    verifiedAt: '2026-12-03T16:00:00.000Z'
  };
}

test('atomically writes nonce tombstone and recovery evidence receipt', async () => {
  const firestore = new FakeFirestore();
  const result = await commitGate04Evidence({ firestore, receipt: receipt() });
  assert.equal(result.evidencePersisted, true);
  assert.equal(firestore.docs.size, 2);
  const records = [...firestore.docs.values()];
  assert.equal(records.some(x => x.schema === 'gacc.gate04.nonce.v1'), true);
  assert.equal(records.some(x => x.schema === 'gacc.gate04.evidence-record.v1' && x.receipt.recoveryProofSha256 === 'b'.repeat(64)), true);
});

test('rejects replay without creating a second evidence record', async () => {
  const firestore = new FakeFirestore();
  const first = receipt();
  await commitGate04Evidence({ firestore, receipt: first });
  await assert.rejects(() => commitGate04Evidence({ firestore, receipt: first }), /already been consumed/);
  assert.equal(firestore.docs.size, 2);
});

test('concurrent submissions produce exactly one accepted evidence record', async () => {
  const firestore = new FakeFirestore();
  const candidate = receipt();
  const results = await Promise.allSettled([
    commitGate04Evidence({ firestore, receipt: candidate }),
    commitGate04Evidence({ firestore, receipt: candidate })
  ]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(results.filter(x => x.status === 'rejected').length, 1);
  assert.equal(firestore.docs.size, 2);
});

test('fails closed without an authenticated Firestore client', async () => {
  await assert.rejects(() => commitGate04Evidence({ receipt: receipt() }), /Authenticated Firestore client/);
});

import { readFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { verifyGate04Acceptance } from '../src/gate04-acceptance.mjs';

const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const subjectBytes = subject => Buffer.from(JSON.stringify(Object.fromEntries(
  ['schema','gateId','incidentId','deviceId','buildDigest','nonce','manifestDigest','lockjawState','restorationStatus','issuedAt','expiresAt','transition'].map(key => [key, subject[key]])
)));
const signedBytes = (role, keyId, subject) => Buffer.from(
  'GACC-LOCKJAW-RECOVERY-V1\\nrole:' + role + '\\nkey:' + keyId + '\\nsubject:' + subjectBytes(subject).toString('utf8')
);

async function validProof(root) {
  const manifest = await readFile(new URL('../inventory/repository.json', new URL('file://' + process.cwd() + '/test/')));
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
    trustedKeys
  };
}

test('end-to-end adapter verifies canonical inventory and persists signed Gate-04 evidence', async () => {
  const f = await validProof(process.cwd());
  const firestore = new FakeFirestore();
  const result = await verifyGate04Acceptance({ root: process.cwd(), ...f, firestore });
  assert.equal(result.status, 'pass');
  assert.equal(result.evidencePersisted, true);
  assert.equal(result.decision, 'RECOVERY_VERIFIED_LOCKJAW_ENGAGED');
  assert.equal(firestore.docs.size, 2);
});

test('end-to-end adapter rejects manifest drift before any Firestore write', async () => {
  const f = await validProof(process.cwd());
  f.expected.manifestDigest = digest('wrong-manifest');
  const firestore = new FakeFirestore();
  await assert.rejects(() => verifyGate04Acceptance({ root: process.cwd(), ...f, firestore }), /does not match the verified canonical repository inventory/);
  assert.equal(firestore.docs.size, 0);
});
