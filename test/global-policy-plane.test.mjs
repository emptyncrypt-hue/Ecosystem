import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("global policy plane defaults to deny and requires independent approvals", async () => {
  const policy = JSON.parse(await readFile(new URL("../config/global-policy-plane.json", import.meta.url), "utf8"));
  assert.equal(policy.mode, "proposal-only");
  assert.equal(policy.defaultDecision, "DENY");
  assert.equal(policy.crypto.signature, "Ed25519");
  assert.equal(policy.release.distinctApproversRequired, 2);
  assert.equal(policy.evidence.requireIndependentTpmVerifierSignature, true);
  assert.equal(policy.promotion.productionMutationRequiresEnvironmentApproval, true);
  assert.ok(policy.excludedAutonomy.includes("verification-code self-modification"));
});

test("global target matrix is explicit and unique", async () => {
  const policy = JSON.parse(await readFile(new URL("../config/global-policy-plane.json", import.meta.url), "utf8"));
  assert.deepEqual([...new Set(policy.release.targets)], policy.release.targets);
  assert.ok(policy.release.targets.includes("GCE"));
  assert.ok(policy.release.targets.includes("GKE"));
  assert.ok(policy.release.targets.includes("DNS_ZONE"));
});
