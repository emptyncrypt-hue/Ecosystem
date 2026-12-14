# Windows endpoint governance E2E

This workflow adds a repeatable, read-only posture inventory for the two DUNE-SUB Windows workstations and a CI contract test.

## Local collection

Run once on each workstation from an elevated PowerShell session only if local policy requires access to the relevant Windows security cmdlets:

\`\`\`powershell
./scripts/endpoint-inventory.ps1 -DeviceAlias "Endpoint-01" -OutputPath "$HOME/Endpoint-01-evidence.json"
./scripts/endpoint-inventory.ps1 -DeviceAlias "Endpoint-02" -OutputPath "$HOME/Endpoint-02-evidence.json"
node ./scripts/validate-endpoint-evidence.mjs "$HOME/Endpoint-01-evidence.json"
node ./scripts/validate-endpoint-evidence.mjs "$HOME/Endpoint-02-evidence.json"
\`\`\`

To require all five controls to be enabled, add \`-RequireAllControls\`. The script is read-only: it does not change BitLocker, Secure Boot, TPM, Defender, firewall, BIOS, accounts, or network settings. Unknown or unavailable controls remain \`unknown\`; strict mode exits nonzero.

## Evidence boundary

The JSON contains an operator-selected alias, OS version/build, control states and timestamp. It intentionally excludes usernames, serial numbers, hardware identifiers, recovery keys, file listings, process lists and credentials. Keep workstation reports local unless an approved evidence channel and retention policy are configured.

This inventory is posture evidence, **not** TPM quote verification, measured-boot attestation, TEE attestation, mTLS enrollment, or proof that GACC authorized the device. Those require a configured verifier, trust roots, challenge/nonce binding and independently signed receipts. The existing \`npm run verify:identity\` and Gate-04 process remain the authoritative signed acceptance path.

## CI meaning

The Ubuntu job tests the evidence schema and negative cases. The Windows GitHub-hosted runner executes the PowerShell collector and validates its output format. Hosted-runner hardware capabilities are not treated as production endpoint compliance, and CI does not upload the generated evidence artifact.

## Production rollout

1. Run the collector locally on Endpoint-01 and Endpoint-02.
2. Review every \`unknown\` or \`disabled\` result.
3. Remediate only after confirming recovery keys, hardware support and operator approval.
4. Enroll each device with an independent identity and challenge-bound attestation.
5. Obtain signed GACC gate receipts for the exact build and device evidence.
6. Keep regional replication disabled until the destination region and residency policy are independently verified.
