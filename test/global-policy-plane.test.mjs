import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { canonicalJson, digestHex, trustedKeys, verifyEd25519 } from "../services/policy-plane/shared/crypto.mjs";

globalThis.crypto ??= webcrypto;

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

test("canonical JSON and SHA-256 are deterministic", async () => {
  assert.equal(canonicalJson({ z: 1, a: { y: true, b: "x" } }), '{"a":{"b":"x","y":true},"z":1}');
  assert.equal(await digestHex(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("Ed25519 signatures verify only the exact canonical statement", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const b64 = bytes => Buffer.from(bytes).toString("base64url");
  const statement = { clusterId: "europe-1", term: 7, nonce: "0123456789abcdef" };
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(canonicalJson(statement))));
  const keys = trustedKeys(JSON.stringify({ "ci-test-key": b64(raw) }));
  assert.equal(await verifyEd25519(statement, b64(signature), "ci-test-key", keys), true);
  assert.equal(await verifyEd25519({ ...statement, term: 8 }, b64(signature), "ci-test-key", keys), false);
  assert.equal(await verifyEd25519(statement, b64(signature), "unknown-key", keys), false);
});
