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
