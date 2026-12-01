import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {FileNonceStore,verifyLockjawRecovery} from '../src/lockjaw-recovery.mjs';
const roles=['recovery','trustedLeader','independentObserver'];
const digest=x=>'sha256:'+createHash('sha256').update(x).digest('hex');
const canon=s=>JSON.stringify(Object.fromEntries(['schema','gateId','incidentId','deviceId','buildDigest','nonce','manifestDigest','lockjawState','restorationStatus','issuedAt','expiresAt','transition'].map(k=>[k,s[k]])));
const bytes=(r,id,s)=>Buffer.from('GACC-LOCKJAW-RECOVERY-V1\nrole:'+r+'\nkey:'+id+'\nsubject:'+canon(s));
function fixture(){
 const pairs=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
 const trustedKeys=Object.fromEntries(roles.map(r=>[r,{keyId:r+'-test-key',publicKeyPem:pairs[r].publicKey.export({type:'spki',format:'pem'}).toString()}]));
 const subject={schema:'gacc.lockjaw.recovery.v1',gateId:'GACC-GATE-04',incidentId:'INC-TEST-001',deviceId:'DEVICE-TEST-001',buildDigest:digest('build'),nonce:'A'.repeat(43),manifestDigest:digest('manifest'),lockjawState:'ENGAGED',restorationStatus:'VERIFIED',issuedAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+120000).toISOString(),transition:{from:'LOCKJAW_ENGAGED',to:'RECOVERY_VERIFIED_LOCKJAW_ENGAGED'}};
 const attestations=Object.fromEntries(roles.map(r=>{const id=trustedKeys[r].keyId;return [r,{keyId:id,signature:sign(null,bytes(r,id,subject),pairs[r].privateKey).toString('base64')}]}));
 return {proofBytes:Buffer.from(JSON.stringify({subject,attestations})),expected:{incidentId:subject.incidentId,deviceId:subject.deviceId,buildDigest:subject.buildDigest,nonce:subject.nonce,manifestDigest:subject.manifestDigest},trustedKeys,subject,attestations,pairs};
}
async function store(fn){const d=await mkdtemp(path.join(tmpdir(),'gate04-'));try{return await fn(new FileNonceStore(d));}finally{await rm(d,{recursive:true,force:true});}}
test('accepts three independent Ed25519 attestations and hashes exact proof bytes',async()=>{const f=fixture();await store(async nonceStore=>{const r=await verifyLockjawRecovery({...f,nonceStore});assert.equal(r.gateId,'GACC-GATE-04');assert.equal(r.status,'pass');assert.equal(r.subject.lockjawState,'ENGAGED');assert.equal(Buffer.from(r.recoveryProofBase64,'base64').compare(f.proofBytes),0);assert.equal(r.recoveryProofSha256,createHash('sha256').update(f.proofBytes).digest('hex'));});});
test('atomic nonce store admits only one concurrent use',async()=>{const f=fixture();await store(async nonceStore=>{const results=await Promise.allSettled([verifyLockjawRecovery({...f,nonceStore}),verifyLockjawRecovery({...f,nonceStore})]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1);});});
test('rejects missing attestation and mismatched incident, device, build, nonce, or manifest',async()=>{const f=fixture();await store(async nonceStore=>{const p=JSON.parse(f.proofBytes);delete p.attestations.trustedLeader;await assert.rejects(()=>verifyLockjawRecovery({...f,proofBytes:Buffer.from(JSON.stringify(p)),nonceStore}),/Missing trusted/);for(const field of ['incidentId','deviceId','buildDigest','nonce','manifestDigest']){const expected={...f.expected,[field]:field==='buildDigest'||field==='manifestDigest'?digest('other'):field==='nonce'?'B'.repeat(43):'OTHER'};await assert.rejects(()=>verifyLockjawRecovery({...f,expected,nonceStore}),new RegExp(field+' mismatch'));}});});
test('rejects invalid transition, disengaged LOCKJAW, expiry, and future issue time',async()=>{const f=fixture();await store(async nonceStore=>{for(const [change,pattern] of [[s=>s.transition.to='LOCKJAW_DISENGAGED',/Invalid independently/],[s=>s.lockjawState='DISENGAGED',/must remain ENGAGED/],[s=>s.expiresAt=new Date(Date.now()-1000).toISOString(),/timestamps are invalid/],[s=>s.issuedAt=new Date(Date.now()+60000).toISOString(),/timestamps are invalid/]]){const p=JSON.parse(f.proofBytes);change(p.subject);await assert.rejects(()=>verifyLockjawRecovery({...f,proofBytes:Buffer.from(JSON.stringify(p)),nonceStore}),pattern);}});});
test('rejects reuse of one signer key across trust domains',async()=>{const f=fixture();f.trustedKeys.trustedLeader={...f.trustedKeys.recovery};await store(async nonceStore=>assert.rejects(()=>verifyLockjawRecovery({...f,nonceStore}),/Unknown or duplicate/));});
test('fails closed when durable nonce storage is unavailable',async()=>{const f=fixture();await assert.rejects(()=>verifyLockjawRecovery({...f,nonceStore:{consume:async()=>{throw Error('offline');}}}),/offline|blocked/);});
