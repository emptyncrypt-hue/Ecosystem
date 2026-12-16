import { DurableObject } from "cloudflare:workers";
import { decodeB64Url, digestHex, trustedKeys, verifyEd25519 } from "../../shared/crypto.mjs";
const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const hash=/^[a-f0-9]{64}$/;
export class EvidenceReplayGuard extends DurableObject {
  constructor(ctx,env) { super(ctx,env); this.serial=Promise.resolve(); }
  consume(nonce) {
    const result=this.serial.then(async()=>{
      const now=Date.now(); const prior=await this.ctx.storage.get("nonces") ?? [];
      const recent=prior.filter(item=>item.at>now-86400000);
      if(recent.some(item=>item.value===nonce)) return false;
      recent.push({value:nonce,at:now});
      await this.ctx.storage.put("nonces",recent.slice(-2048));
      return true;
    });
    this.serial=result.catch(()=>undefined);
    return result;
  }
}
export default { async fetch(request,env) {
  const url=new URL(request.url);
  if(request.method==="GET" && url.pathname==="/health") return reply({ok:true,service:"dunesub-evidence-verifier",algorithms:["SHA-256","Ed25519"]});
  if(request.method!=="POST" || url.pathname!=="/v1/evidence/verify") return reply({error:"Not found"},404);
  const declared=Number(request.headers.get("content-length")||0);
  if(declared>1572864) return reply({verified:false,reason:"REQUEST_TOO_LARGE"},413);
  try {
    const input=await request.json(); const {signature,payloadBase64,tpmEvidence,...statement}=input;
    if(statement.schema!=="dunesub.evidence.v1" || !["deviceId","buildId","incidentId","nonce","keyId"].every(k=>typeof statement[k]==="string" && statement[k].length>0) ||
      !hash.test(statement.payloadSha256) || typeof payloadBase64!=="string" || !tpmEvidence ||
      tpmEvidence.verdict!=="verified" || !hash.test(tpmEvidence.quoteDigest) || !hash.test(tpmEvidence.pcrPolicyDigest) ||
      typeof tpmEvidence.verifierKeyId!=="string" || typeof tpmEvidence.verifierSignature!=="string") return reply({verified:false,reason:"INVALID_EVIDENCE_SCHEMA"},422);
    const payload=decodeB64Url(payloadBase64);
    if(payload.length>1048576) return reply({verified:false,reason:"PAYLOAD_TOO_LARGE"},413);
    const actual=await digestHex(payload);
    if(actual!==statement.payloadSha256) return reply({verified:false,reason:"PAYLOAD_DIGEST_MISMATCH"},422);
    const deviceStatement={...statement,payloadBase64,tpmEvidence};
    if(!await verifyEd25519(deviceStatement,signature,statement.keyId,trustedKeys(env.DEVICE_TRUSTED_KEYS))) return reply({verified:false,reason:"DEVICE_SIGNATURE_INVALID"},401);
    const tpmStatement={deviceId:statement.deviceId,buildId:statement.buildId,nonce:statement.nonce,quoteDigest:tpmEvidence.quoteDigest,pcrPolicyDigest:tpmEvidence.pcrPolicyDigest,verdict:tpmEvidence.verdict};
    if(!await verifyEd25519(tpmStatement,tpmEvidence.verifierSignature,tpmEvidence.verifierKeyId,trustedKeys(env.TPM_VERIFIER_TRUSTED_KEYS))) return reply({verified:false,reason:"TPM_VERIFIER_SIGNATURE_INVALID"},401);
    const fresh=await env.EVIDENCE_REPLAY.getByName(statement.deviceId).consume(statement.nonce);
    if(!fresh) return reply({verified:false,reason:"REPLAYED_NONCE"},409);
    return reply({verified:true,receipt:{schema:"dunesub.evidence-receipt.v1",incidentId:statement.incidentId,deviceId:statement.deviceId,buildId:statement.buildId,nonce:statement.nonce,payloadSha256:actual,quoteDigest:tpmEvidence.quoteDigest,pcrPolicyDigest:tpmEvidence.pcrPolicyDigest,verifierKeyId:tpmEvidence.verifierKeyId,verifiedAt:new Date().toISOString()},note:"TPM quote parsing and PCR appraisal are performed by the separately trusted verifier, not this Worker."});
  } catch(error) {
    console.error(JSON.stringify({event:"evidence_rejected",reason:error instanceof Error?error.message:"unknown"}));
    return reply({verified:false,reason:"INVALID_EVIDENCE_REQUEST"},400);
  }
}};
