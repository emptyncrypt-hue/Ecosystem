#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const allowed = new Set(['enabled', 'disabled', 'unknown']);
const requiredControls = [
  'tpm20',
  'secureBoot',
  'bitLockerXtsAes256',
  'defenderRealtime',
  'windowsFirewall',
];

export function validateEndpointEvidence(value, { requireCompliant = false } = {}) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return ['Evidence must be a JSON object.'];
  }
  if (value.schemaVersion !== 1) errors.push('schemaVersion must equal 1.');
  if (typeof value.deviceAlias !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(value.deviceAlias)) {
    errors.push('deviceAlias is missing or invalid.');
  }
  if (value.platform !== 'Windows') errors.push('platform must be Windows.');
  if (typeof value.capturedAt !== 'string' || Number.isNaN(Date.parse(value.capturedAt))) {
    errors.push('capturedAt must be a valid timestamp.');
  }
  if (!value.operatingSystem || typeof value.operatingSystem.caption !== 'string' ||
      typeof value.operatingSystem.version !== 'string' || typeof value.operatingSystem.build !== 'string') {
    errors.push('operatingSystem caption, version, and build are required.');
  }
  if (!value.controls || typeof value.controls !== 'object' || Array.isArray(value.controls)) {
    errors.push('controls object is required.');
  } else {
    for (const name of requiredControls) {
      const status = value.controls[name];
      if (!allowed.has(status)) errors.push(\`controls.\${name} must be enabled, disabled, or unknown.\`);
      else if (requireCompliant && status !== 'enabled') errors.push(\`controls.\${name} is not compliant.\`);
    }
  }
  if (value.evidenceMode !== 'local-posture-inventory') errors.push('evidenceMode is invalid.');
  if (value.hardwareAttestation !== 'not-performed') errors.push('hardwareAttestation must not overstate this inventory as attestation.');
  return errors;
}

async function main() {
  const path = process.argv[2];
  const requireCompliant = process.argv.includes('--require-compliant');
  if (!path) throw new Error('Usage: node scripts/validate-endpoint-evidence.mjs <evidence.json> [--require-compliant]');
  const evidence = JSON.parse(await readFile(path, 'utf8'));
  const errors = validateEndpointEvidence(evidence, { requireCompliant });
  if (errors.length) {
    for (const error of errors) console.error(\`FAIL: \${error}\`);
    process.exitCode = 1;
    return;
  }
  console.log(\`Endpoint evidence schema valid: \${evidence.deviceAlias}\`);
}
if (process.argv[1] && import.meta.url === new URL(\`file://\${process.argv[1]}\`).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
