import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEndpointEvidence } from '../scripts/validate-endpoint-evidence.mjs';

const valid = () => ({
  schemaVersion: 1,
  deviceAlias: 'Endpoint-01',
  capturedAt: '2026-12-14T01:00:00.000Z',
  platform: 'Windows',
  operatingSystem: { caption: 'Windows 11 Pro', version: '10.0', build: '26100' },
  controls: {
    tpm20: 'enabled',
    secureBoot: 'enabled',
    bitLockerXtsAes256: 'enabled',
    defenderRealtime: 'enabled',
    windowsFirewall: 'enabled',
  },
  evidenceMode: 'local-posture-inventory',
  hardwareAttestation: 'not-performed',
});

test('accepts a structurally valid endpoint inventory without claiming attestation', () => {
  assert.deepEqual(validateEndpointEvidence(valid()), []);
});

test('fails closed when required controls are unknown or disabled in compliance mode', () => {
  const evidence = valid();
  evidence.controls.tpm20 = 'unknown';
  evidence.controls.bitLockerXtsAes256 = 'disabled';
  const errors = validateEndpointEvidence(evidence, { requireCompliant: true });
  assert.equal(errors.length, 2);
  assert.match(errors.join(' '), /controls\.tpm20 is not compliant/);
  assert.match(errors.join(' '), /controls\.bitLockerXtsAes256 is not compliant/);
});

test('rejects malformed or incomplete evidence', () => {
  const evidence = valid();
  delete evidence.controls.windowsFirewall;
  evidence.deviceAlias = '../host';
  evidence.hardwareAttestation = 'verified';
  const errors = validateEndpointEvidence(evidence);
  assert.ok(errors.some(error => /deviceAlias/.test(error)));
  assert.ok(errors.some(error => /windowsFirewall/.test(error)));
  assert.ok(errors.some(error => /must not overstate/.test(error)));
});

test('rejects unknown control states instead of silently passing them', () => {
  const evidence = valid();
  evidence.controls.secureBoot = 'maybe';
  assert.ok(validateEndpointEvidence(evidence).some(error => /secureBoot/.test(error)));
});
