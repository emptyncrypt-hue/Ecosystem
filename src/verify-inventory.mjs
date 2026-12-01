#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import path from 'node:path';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(Object.fromEntries(Object.keys(value).filter(k => k !== 'signature').sort().map(k => [k, value[k]])));
const fail = message => { throw new Error(message); };

export async function verifyInventory(root = process.cwd()) {
  const inventory = JSON.parse(await readFile(path.join(root, 'inventory/repository.json'), 'utf8'));
  const gates = JSON.parse(await readFile(path.join(root, 'inventory/acceptance-gates.json'), 'utf8'));
  const safePath = value => typeof value === 'string' && value.length > 0 && !path.isAbsolute(value) && !value.includes('\\') && !value.includes('\0') && !value.split('/').includes('..');
  if (inventory.schemaVersion !== 1 || inventory.algorithm !== 'sha256' || !Array.isArray(inventory.artifacts) || inventory.artifacts.length === 0 || !safePath(inventory.sourceManifest)) fail('Invalid repository inventory schema.');
  const sourceManifest = JSON.parse(await readFile(path.join(root, inventory.sourceManifest), 'utf8'));
  if (sourceManifest.schema_version !== 1 || sourceManifest.target_repository !== 'emptyncrypt-hue/Ecosystem' || !Array.isArray(sourceManifest.source_files)) fail('Invalid source manifest schema.');
  const expectedGates = ['manifest-integrity','provenance-signature','build-identity','security-verification','deployment-readiness'];
  const requiredReceiptFields = ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest','signature'];
  const signedReceiptFields = ['schemaVersion','gateId','status','subjectSha256','issuedAt','expiresAt','buildDigest'];
  if (gates.schemaVersion !== 1 || gates.signatureAlgorithm !== 'Ed25519' || gates.trustedPublicKeyEnv !== 'GACC_TRUSTED_ED25519_PUBLIC_KEY' || JSON.stringify(gates.receiptSchema?.required) !== JSON.stringify(requiredReceiptFields) || JSON.stringify(gates.receiptSchema?.signedFields) !== JSON.stringify(signedReceiptFields) || !Array.isArray(gates.gates) || gates.gates.length !== expectedGates.length || new Set(gates.gates.map(g => g.id)).size !== expectedGates.length || expectedGates.some(id => !gates.gates.some(g => g.id === id && g.required === true && typeof g.acceptance === 'string' && g.acceptance.length > 0))) fail('Invalid fail-closed acceptance-gate policy.');
  const seen = new Set();
  for (const item of inventory.artifacts) {
    if (!item || !safePath(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256) || seen.has(item.path)) fail('Invalid or duplicate inventory artifact entry.');
    const sourceItem = sourceManifest.source_files.find(entry => entry && entry.path === item.path);
    if (!sourceItem || sourceItem.sha256 !== item.sha256) fail('Inventory/source-manifest mismatch: ' + item.path);
    seen.add(item.path);
    const bytes = await readFile(path.join(root, item.path));
    const actualDigest = sha256(bytes);
    if (actualDigest !== item.sha256) fail('SHA-256 integrity mismatch: ' + item.path + ' (expected ' + item.sha256 + ', actual ' + actualDigest + ')');
  }
  return { ok: true, artifactsVerified: seen.size, gatesDefined: gates.gates.length };
}

export async function verifyReceipts(root, receiptsPath, expectedBuildDigest) {
  const gates = JSON.parse(await readFile(path.join(root, 'inventory/acceptance-gates.json'), 'utf8'));
  const receipts = JSON.parse(await readFile(receiptsPath, 'utf8'));
  if (!Array.isArray(receipts)) fail('Gate receipts must be a JSON array.');
  const pem = process.env[gates.trustedPublicKeyEnv];
  if (!pem) fail('Trusted Ed25519 public key is not configured; acceptance remains NO-GO.');
  const key = createPublicKey(pem);
  const required = new Set(gates.gates.filter(g => g.required).map(g => g.id));
  const subjectSha256 = sha256(await readFile(path.join(root, 'inventory/repository.json')));
  const now = Date.now();
  for (const receipt of receipts) {
    if (receipt.schemaVersion !== 1 || !required.has(receipt.gateId) || receipt.status !== 'pass' || receipt.subjectSha256 !== subjectSha256 || receipt.buildDigest !== expectedBuildDigest || typeof receipt.signature !== 'string') fail('Gate receipt does not match the candidate subject/build or is not passing.');
    const issued = Date.parse(receipt.issuedAt), expires = Date.parse(receipt.expiresAt);
    if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now || expires <= now || expires <= issued) fail('Gate receipt is expired or has invalid timestamps.');
    const signature = Buffer.from(receipt.signature, 'base64');
    if (!signature.length || !verifySignature(null, Buffer.from(canonical(receipt)), key, signature)) fail('Gate receipt signature is invalid.');
    required.delete(receipt.gateId);
  }
  if (required.size) fail('Missing required gate receipts: ' + [...required].join(', '));
  return { ok: true, gatesPassed: gates.gates.length, buildDigest: expectedBuildDigest };
}

async function main(args) {
  const root = process.cwd();
  const receiptsIndex = args.indexOf('--receipts');
  const buildIndex = args.indexOf('--build-digest');
  const base = await verifyInventory(root);
  if (receiptsIndex >= 0) {
    if (!args[receiptsIndex + 1] || buildIndex < 0 || !args[buildIndex + 1]) fail('Both --receipts and --build-digest are required.');
    console.log(JSON.stringify(await verifyReceipts(root, args[receiptsIndex + 1], args[buildIndex + 1])));
  } else {
    console.log(JSON.stringify(base));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
