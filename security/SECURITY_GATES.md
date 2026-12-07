# Production security gates

Status: implementation branch; production enforcement is **not yet active** until repository rules and environment reviewers are enabled.

## Threat model

Protect the Cloudflare account and zone, Workers, D1/KV/Queues, GitHub source and workflows, and the `plammih` Cloud Run service from unauthorized changes, destructive API calls, credential misuse, and supply-chain compromise.

The reported Frankfurt origin is an investigation lead, not attribution. A Cloudflare Ray ID suffix such as `FRA` identifies the Cloudflare edge data centre handling a request; it does not identify the client source. Do not block Germany, Frankfurt, or `europe-west3` as a geographic blanket rule. The Cloud Run replica in `europe-west3` is a legitimate dependency and must remain reachable.

## Gates

1. **Identity** — require phishing-resistant MFA for account owners and deployers; use individual accounts; remove stale sessions and unknown members after verification; use scoped, expiring API tokens. Never store Cloudflare or Google credentials in repository files.
2. **Source control** — protect `main`; require pull requests, at least one independent approval, CODEOWNERS review, required CI checks, stale approval dismissal, and no force pushes or branch deletion. Restrict ruleset bypass to a documented break-glass identity.
3. **Deployment** — production deploys only from `main`, through protected GitHub Environments with required reviewers. Cloud Run deployment is pinned to service `plammih`, region `europe-west3`, and an immutable Artifact Registry SHA-256 digest. Use GitHub OIDC / Workload Identity Federation; no service-account key JSON.
4. **Cloudflare administration** — separate read-only monitoring tokens from deployment tokens. Do not grant routine automation account-wide Workers Scripts Write, DNS Write, Zone Settings Write, or Account Settings Write. Require a separate, human-controlled break-glass credential for destructive account operations.
5. **Destructive-operation guard** — prohibit routine automation from deleting Workers, deployments, D1 databases, KV namespaces, queues, DNS records, certificates, or zones. Treat replacement of production script content, bindings, secrets, routes, or DNS as a protected change requiring review and a recovery snapshot.
6. **Integrity and recovery** — retain versioned source, immutable image digests, configuration exports, and encrypted backups outside the production account. Verify SHA-256 before restore. Test restoration into an isolated environment before production recovery.
7. **Detection** — alert on Worker deletion/content replacement, token creation or permission changes, DNS changes, route changes, zone setting changes, new GitHub deploy workflows, force pushes, environment changes, and unusual failed authentication. Preserve Cloudflare and GitHub audit logs externally.
8. **Incident containment** — on confirmed compromise, preserve evidence first; revoke the affected token/session, rotate dependent secrets, disable the compromised deploy identity, and restore from a verified known-good snapshot. Do not destroy resources or block a whole country as a first response.

## Deployment-specific controls

- `plammih`: production deploy workflow accepts only the approved service and active replica region. Artifact Registry image location and Cloud Run runtime region are separate concepts; keep the image URI digest-pinned.
- SEO Agent and injector: manual production dispatch is restricted to `main`; protected GitHub Environment approval remains mandatory.
- SEO metadata publishing remains approval-gated; `AUTO_APPLY_FIELDS` stays empty.
- Existing Squarespace origin and production DNS must not be changed by this security rollout.

## Current verified observations (2026-12-07)

- GitHub `main` was reported by the repository API as **unprotected**. A CODEOWNERS file and CI guard do not themselves enforce reviews until a repository ruleset/branch-protection policy is enabled.
- Cloudflare account audit log query showed no Worker scripts in the account at inspection time and no IP Access rules. Cloudflare managed request firewall rulesets were present.
- The sampled audit records included Page Shield setting toggles performed through the authenticated user account from IP `95.42.9.110`, plus automated certificate/DNS validation events. These records alone do not prove an intruder or establish a Frankfurt client source.
- A Cloudflare Ray ID suffix `FRA` is an edge location indicator, not client geolocation.

## Required administrator actions before production enforcement

1. Enable a repository ruleset for `main` with PR-only changes, independent approval, CODEOWNERS, required `security-gates` status, stale approval dismissal, blocked force-push and deletion, and restricted bypass.
2. Configure GitHub Environments `production` and `seo-production` with required reviewers and prevent self-review where available.
3. Reduce Cloudflare API tokens to least privilege and store separate read-only and deploy tokens in GitHub Environment secrets.
4. Export and verify current Cloudflare zone configuration, Worker metadata, D1 schema/data, KV values, and Queue configuration before any remediation or restore.
5. Inspect full Cloudflare audit logs and request/security event logs for source IPs, actor IDs, token events, action results, and request IDs before any targeted IP restriction.

This branch does not claim that account-wide security controls or production Cloudflare changes have been applied.
