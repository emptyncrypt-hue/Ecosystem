import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
const DOMAIN='GACC-LOCKJAW-RECOVERY-V1', SCHEMA='gacc.lockjaw.recovery.v1', GATE='GACC-GATE-04';
const ROLES=['recovery','trustedLeader','independentObserver'];
const sha256=b=>createHash('sha256').update(b).digest('hex');
const fail=m=>{throw new Error(m);};
const subjectBytes=s=>Buffer.from(JSON.stringify(Object.fromEntries(['schema','gateId','incidentId','deviceId','buildDigest','nonce','manifestDigest','lockjawState','restorationStatus','issuedAt','expiresAt','transition'].map(k=>[k,s[k]]))));
const signedBytes=(role,keyId,s)=>Buffer.from(`${DOMAIN}\nrole:${role}\nkey:${keyId}\nsubject:${subjectBytes(s).toString('utf8')}`);
const str=(v,re,n)=>{if(typeof v!=='string'||!re.test(v))fail('Invalid '+n+'.');};
function validate(s,e,now,skew,ttl){
 if(!s||s.schema!==SCHEMA||s.gateId!==GATE)fail('Unsupported recovery proof schema or gate.');
 for(const k of ['incidentId','deviceId']){str(s[k],/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,k);if(s[k]!==e[k])fail('Recovery proof '+k+' mismatch.');}
 for(const k of ['buildDigest','manifestDigest']){str(s[k],/^sha256:[a-f0-9]{64}$/,k);if(s[k]!==e[k])fail('Recovery proof '+k+' mismatch.');}
 str(s.nonce,/^[A-Za-z0-9_-]{43}$/,'nonce');if(s.nonce!==e.nonce)fail('Recovery proof nonce mismatch.');
 if(s.lockjawState!=='ENGAGED')fail('LOCKJAW must remain ENGAGED.');
 if(s.restorationStatus!=='VERIFIED')fail('Manifest restoration is not VERIFIED.');
 if(s.transition?.from!=='LOCKJAW_ENGAGED'||s.transition?.to!=='RECOVERY_VERIFIED_LOCKJAW_ENGAGED')fail('Invalid independently attested state transition.');
 const i=Date.parse(s.issuedAt),x=Date.parse(s.expiresAt);
 if(!Number.isFinite(i)||!Number.isFinite(x)||i>now+skew||x<=now||x<=i||x-i>ttl)fail('Recovery proof timestamps are invalid, expired, or outside the permitted lifetime.');
}
export class FileNonceStore{
 constructor(directory){if(!directory||typeof directory!=='string')throw new TypeError('Persistent nonce directory required.');this.directory=path.resolve(directory);}
 async consume(scope,nonce){
  const key=sha256(Buffer.from(scope+'\0'+nonce));await mkdir(this.directory,{recursive:true,mode:0o700});let h;
  try{h=await open(path.join(this.directory,key),'wx',0o600);await h.writeFile(JSON.stringify({scope,nonce,consumedAt:new Date().toISOString()}));await h.sync();}
  catch(e){if(e?.code==='EEXIST')fail('Recovery proof nonce has already been consumed (replay).');fail('Persistent nonce consumption failed; acceptance is blocked.');}
  finally{await h?.close().catch(()=>{});}
 }
}
/** Production nonceStore must be a shared atomic durable store. FileNonceStore is single-host only. */
export async function verifyLockjawRecovery({proofBytes,expected,trustedKeys,nonceStore,now=Date.now(),maxClockSkewMs=30000,maxLifetimeMs=300000}){
 if(!Buffer.isBuffer(proofBytes)||!proofBytes.length||proofBytes.length>262144)fail('Recovery proof bytes are missing or exceed the size limit.');
 if(!expected||!trustedKeys||!nonceStore||typeof nonceStore.consume!=='function')fail('Expected bindings, trusted keys, and an atomic nonce store are required.');
 let proof;try{proof=JSON.parse(proofBytes.toString('utf8'));}catch{fail('Recovery proof is not valid UTF-8 JSON.');}
 const s=proof?.subject;validate(s,expected,now,maxClockSkewMs,maxLifetimeMs);
 if(!proof.attestations||typeof proof.attestations!=='object'||Array.isArray(proof.attestations))fail('Recovery proof attestations are missing.');
 const fingerprints=new Set(),ids=new Set(),verified={};
 for(const role of ROLES){
  const a=proof.attestations[role],t=trustedKeys[role];if(!a||!t||typeof t.keyId!=='string'||typeof t.publicKeyPem!=='string')fail('Missing trusted '+role+' attestation configuration.');
  if(a.keyId!==t.keyId||ids.has(a.keyId))fail('Unknown or duplicate attestation key ID.');ids.add(a.keyId);
  let key;try{key=createPublicKey(t.publicKeyPem);}catch{fail('Configured attestation public key is invalid.');}
  if(key.asymmetricKeyType!=='ed25519')fail('Only Ed25519 attestation keys are accepted.');
  const fp=sha256(key.export({type:'spki',format:'der'}));if(fingerprints.has(fp))fail('Recovery, leader, and observer keys must belong to separate trust domains.');fingerprints.add(fp);
  if(typeof a.signature!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(a.signature))fail('Missing or malformed '+role+' signature.');
  const sig=Buffer.from(a.signature,'base64');if(sig.length!==64||!verifySignature(null,signedBytes(role,a.keyId,s),key,sig))fail('Invalid '+role+' Ed25519 signature.');
  verified[role]=a.keyId;
 }
 const scope=[GATE,s.incidentId,s.deviceId,s.buildDigest].join(':');await nonceStore.consume(scope,s.nonce);
 return {schema:'gacc.gate04.receipt.v1',gateId:GATE,status:'pass',decision:'RECOVERY_VERIFIED_LOCKJAW_ENGAGED',
  subject:{incidentId:s.incidentId,deviceId:s.deviceId,buildDigest:s.buildDigest,nonce:s.nonce,manifestDigest:s.manifestDigest,lockjawState:s.lockjawState,restorationStatus:s.restorationStatus,transition:s.transition,issuedAt:s.issuedAt,expiresAt:s.expiresAt},
  recoveryProofBase64:proofBytes.toString('base64'),recoveryProofSha256:sha256(proofBytes),signerKeyIds:verified,verifier:'dunesub-gacc-lockjaw-gate04/1.0.0',verifiedAt:new Date(now).toISOString()};
}