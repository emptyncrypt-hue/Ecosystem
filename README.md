# Ecosystem

Device Policy Framework and Dune-Sub repository integration tools.

The repository includes the imported framework documents, maintained configuration examples, and a dependency-free Node.js toolchain for artifact validation, credential-pattern scanning, and guarded GitHub synchronization. The SEO service is maintained in `services/seo-agent` with its own pinned Cloudflare tooling.

## Run the checks

Use Node.js 22.8 or later. The Node tools need no third-party packages.

```sh
npm run check
npm run validate:inventory
npm run sync -- --output dist/ecosystem-sync.json
npm run validate:payload -- --bundle dist/ecosystem-sync.json
```

`npm run check` runs the tests, validates payloads, verifies the canonical `inventory/repository.json` SHA-256 pins and five fail-closed acceptance gates, and scans working-tree text files for known credential patterns. `npm run verify:identity -- --build-digest SHA256 --receipts evidence/gate-receipts.json` additionally requires five signed Ed25519 gate receipts and `GACC_TRUSTED_ED25519_PUBLIC_KEY`; missing or invalid evidence fails closed. The generated synchronization bundle contains sorted source paths, byte counts, SHA-256 hashes, and the configured destination.

## Synchronize source files

The default operation writes a local bundle. Destination and size limits are configured in [gateway-policies.json](config/gateway-policies.json).

An explicit push requires a GitHub token with repository contents write access and the current remote branch head. Workflow changes also require the token's workflow permission. Set `GH_TOKEN` or `GITHUB_TOKEN` through your environment or secret manager, then run:

```sh
npm run sync -- --push --expected-head CURRENT_FULL_REMOTE_COMMIT_SHA
```

The tool checks the expected head before creating a commit, preserves unrelated remote files, checks the head again, and updates the branch with `force: false`. A forward or divergent branch change is rejected by GitHub. GitHub's ref API does not offer an atomic expected-head compare-and-swap; a concurrent backward reset can occur after the final read. Coordinate branch resets while synchronizing. It rejects unsafe paths, symlinks, invalid UTF-8, credential patterns, tampered artifact metadata, and payloads above the configured size limits. It updates included files and preserves unrelated remote files.

Cloud Build source snapshots may omit `.git`. [cloudbuild.yml](examples/deployment/cloudbuild.yml) uses the explicit `--snapshot` mode to run checks and create a local bundle from that workspace. Remote publication uses the separate explicit push command.

## SEO agent

The included Cloudflare Worker is configured for `https://www.dunesub.de`. It audits sitemap pages, detects SEO and AI-crawler issues, drafts metadata proposals, and provides an authenticated review dashboard. Approved changes can be applied through the site's shared-KV injector.

Use Node.js 24, then run these commands from the repository root:

```sh
npm run seo:install
npm run seo:verify
```

Verification includes a real local Worker test with HTTP, D1, KV, approvals, and rollback. The manual [deployment workflow](.github/workflows/deploy-seo-agent.yml) and `npm run seo:deploy` provision and deploy the service when `CLOUDFLARE_API_TOKEN` and the separate dashboard `AGENT_TOKEN` are configured as secrets. [Deployment instructions](docs/seo-agent.md) cover credentials, configuration, and connecting the public site.

The Squarespace connection uses `services/seo-injector`, a route Worker that preserves the public hostname and reads the agent's approved overrides. Run `npm run seo:injector:zone` to fetch the configured Cloudflare zone using read-only REST calls, or `npm run seo:injector:status` to check the zone, DNS permissions, and records. Run `npm run seo:injector:deploy` once the Cloudflare zone is active and the Squarespace DNS records are proxied; deployment checks those prerequisites before publishing.

## Cloudflare KV Explorer

The separate [`services/kv-explorer`](services/kv-explorer) MCP Worker reuses the SEO agent's existing `OVERRIDES` namespace. It lists keys and reads text values; confirmed writes and deletes are limited to `override:` keys. Its agentic pipeline tools inspect and reconcile only the Explorer's binding, then validate the live KV binding with a temporary canary. Run `npm run kv-explorer:test` and `npm run kv-explorer:build` for local verification. See the [KV Explorer setup and deployment guide](docs/kv-explorer.md).

## Geospatial candidate monitor

The region-configured [geospatial candidate monitor](docs/geospatial-monitor.md) screens Sentinel-2 L2A imagery for shallow-water spectral anomalies and road-like features missing from OpenStreetMap. Its daily GitHub Actions workflow stays inactive until AOIs and a Google Earth Engine workload identity are configured; results are unverified GeoJSON review artifacts, not confirmed detections.

## Configuration and documentation

- [Integration verification and deployment prerequisites](docs/integration_verification.md)
- [Documents and source index](docs/README.md)
- [Imported-source provenance and current hashes](docs/source_manifest.json)
- [CMEK organization policy setup](config/README.md)
- [Active verification workflow](.github/workflows/verify.yml)
- [SEO service setup, local verification, and deployment](docs/seo-agent.md)
- [Cloudflare KV Explorer setup and deployment](docs/kv-explorer.md)
- [Geospatial candidate monitor setup and limitations](docs/geospatial-monitor.md)
- [Canonical repository inventory and signed acceptance gates](inventory/acceptance-gates.json)
- [Cross-platform dashboard passkeys and recovery](docs/cross-platform-authentication.md)
- [YubiKey PIV hardware key protection and Mac enrollment](docs/yubikey-piv.md)
- [Node ACL contract](contracts/node_acl_smart_contract.sol)

The active workflow runs repository and SEO service tests, builds and verifies a sync bundle, parses configuration files, generates a DOCX blueprint, compiles the ACL contract, and validates the pinned Terraform provider configuration.

Generate a blueprint with Python and the pinned document dependency:

```sh
python -m pip install -r requirements.txt
python scripts/generate_blueprint.py --output generated/Dune-sub_Framework_Blueprint.docx
```

The imported archives preserve their original architecture and deployment reports. Repository synchronization covers source files in GitHub; physical-node attestation, mTLS transport, blockchain deployment, and live cloud policy enforcement require their respective services and credentials. The credential scanner covers current text files and documented patterns; Git history and generated/tooling directories are excluded.
