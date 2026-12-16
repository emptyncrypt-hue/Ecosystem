import { DurableObject } from "cloudflare:workers";
import { trustedKeys, verifyEd25519 } from "../../shared/crypto.mjs";
const reply = (data, status=200) => Response.json(data, {status, headers:{"Cache-Control":"no-store"}});
export class LeaderElection extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.serial = Promise.resolve(); }
  claim(letter) {
    const result = this.serial.then(() => this.claimSerial(letter));
    this.serial = result.catch(() => undefined);
    return result;
  }
  async claimSerial(letter) {
    const now = Date.now();
    const old = await this.ctx.storage.get("state") ?? {term:0, nonces:[], leader:null};
    if (!Number.isSafeInteger(letter.term) || letter.term <= old.term) return {accepted:false, reason:"STALE_TERM"};
    if (old.nonces.includes(letter.nonce)) return {accepted:false, reason:"REPLAYED_NONCE"};
    if (old.leader && old.leader.expiresAt > now && old.leader.candidateId !== letter.candidateId) return {accepted:false, reason:"ACTIVE_LEADER_LEASE"};
    const state = {term:letter.term, nonces:[...old.nonces,letter.nonce].slice(-128), leader:{candidateId:letter.candidateId,term:letter.term,policyDigest:letter.policyDigest,expiresAt:letter.expiresAt}};
    await this.ctx.storage.put("state",state);
    return {accepted:true,leader:state.leader,fencingToken:letter.term};
  }
}
export default { async fetch(request, env) {
  const url = new URL(request.url);
  if (request.method==="GET" && url.pathname==="/health") return reply({ok:true,service:"dunesub-election-coordinator"});
  if (request.method!=="POST" || !url.pathname.startsWith("/v1/elections/")) return reply({error:"Not found"},404);
  const clusterId=url.pathname.slice("/v1/elections/".length);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(clusterId)) return reply({error:"Invalid cluster ID"},400);
  try {
    const body=await request.json(); const {signature,...letter}=body; const now=Date.now();
    if (letter.schema!=="dunesub.election-letter.v1" || letter.clusterId!==clusterId ||
      typeof letter.candidateId!=="string" || letter.candidateId.length<1 || letter.candidateId.length>128 ||
      typeof letter.nonce!=="string" || letter.nonce.length<16 || letter.nonce.length>128 ||
      !/^[a-f0-9]{64}$/.test(letter.policyDigest) || !Number.isSafeInteger(letter.term) ||
      !Number.isSafeInteger(letter.issuedAt) || !Number.isSafeInteger(letter.expiresAt) ||
      letter.issuedAt<now-30000 || letter.issuedAt>now+30000 || letter.expiresAt<=now || letter.expiresAt-now>60000) {
      return reply({accepted:false,reason:"INVALID_ELECTION_LETTER"},422);
    }
    const keys=trustedKeys(env.LEADER_TRUSTED_KEYS);
    if (!await verifyEd25519(letter,signature,letter.keyId,keys)) return reply({accepted:false,reason:"SIGNATURE_INVALID"},401);
    const result=await env.LEADER_ELECTIONS.getByName(clusterId).claim(letter);
    return reply(result,result.accepted?200:409);
  } catch (error) {
    console.error(JSON.stringify({event:"election_rejected",reason:error instanceof Error?error.message:"unknown"}));
    return reply({error:"Invalid election request"},400);
  }
}};
