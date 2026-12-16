import { canonicalJson, digestHex, trustedKeys, verifyEd25519 } from "../../shared/crypto.mjs";
const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const targets=new Set(["GITHUB_ACTIONS","CLOUDFLARE_WORKERS","GCE","GKE","DNS_ZONE","SEO_AGENT"]);
export default { async fetch(request,env) {
  const url=new URL(request.url);
  if(request.method==="GET" && url.pathname==="/health") return reply({ok:true,service:"dunesub-release-gate",mode:"approval-check-only"});
  if(request.method!=="POST" || url.pathname!=="/v1/releases/authorize") return reply({error:"Not found"},404);
  const declared=Number(request.headers.get("content-length")||0);
  if(declared>262144) return reply({authorized:false,reason:"REQUEST_TOO_LARGE"},413);
  try {
    const {manifest,approvals}=await request.json();
    if(!manifest || manifest.schema!=="dunesub.release-manifest.v1" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(manifest.sourceCommit) ||
      !/^[a-f0-9]{64}$/.test(manifest.policyDigest) || !Array.isArray(manifest.targets) || manifest.targets.length===0 ||
      manifest.targets.some(t=>!targets.has(t)) || new Set(manifest.targets).size!==manifest.targets.length ||
      !Number.isSafeInteger(manifest.expiresAt) || manifest.expiresAt<=Date.now() || manifest.expiresAt>Date.now()+900000 ||
      typeof manifest.nonce!=="string" || manifest.nonce.length<16 || manifest.nonce.length>128 || !Array.isArray(approvals)) return reply({authorized:false,reason:"INVALID_RELEASE_MANIFEST"},422);
    const keys=trustedKeys(env.RELEASE_APPROVER_TRUSTED_KEYS); const validKeyIds=new Set();
    for(const approval of approvals) {
      if(!approval || typeof approval.keyId!=="string" || validKeyIds.has(approval.keyId)) continue;
      if(await verifyEd25519(manifest,approval.signature,approval.keyId,keys)) validKeyIds.add(approval.keyId);
    }
    if(validKeyIds.size<2) return reply({authorized:false,reason:"TWO_DISTINCT_TRUSTED_KEYS_REQUIRED",validApprovalCount:validKeyIds.size},403);
    const intent={schema:"dunesub.release-intent.v1",manifest,approvedBy:[...validKeyIds].sort(),decision:"APPROVED_FOR_CI_HANDOFF",sideEffects:"NONE"};
    const intentDigest=await digestHex(new TextEncoder().encode(canonicalJson(intent)));
    return reply({authorized:true,intent,intentDigest,dispatch:"NOT_DISPATCHED",note:"GitHub Environment approval and target-specific OIDC/IAM remain mandatory. No deployment or DNS mutation is performed."});
  } catch(error) {
    console.error(JSON.stringify({event:"release_gate_error",reason:error instanceof Error?error.message:"unknown"}));
    return reply({authorized:false,reason:"INVALID_RELEASE_REQUEST"},400);
  }
}};
