# Cloudflare live KV binding audit

**Audit date:** 2026-12-08  
**Repository baseline:** `main` at `9555891da735da86c5469f826c0755f52eff8dfc`  
**Scope:** Read-only comparison of the deployed Worker configuration/source against the repository configuration.

## Findings

The repository source already uses the intended KV binding names:

| Worker | Repository source binding | Repository configuration |
|---|---|---|
| `dunesub-seo-agent` | `env.OVERRIDES` in `services/seo-agent/src/overrides.ts` | `OVERRIDES` in `services/seo-agent/wrangler.example.jsonc` |
| `dunesub-seo-injector` | `env.SEO_OVERRIDES` in `services/seo-agent/injector/src/index.ts` | `SEO_OVERRIDES` in `services/seo-agent/injector/wrangler.example.jsonc` |

The live Cloudflare settings inspection reported those same configured binding names, each pointing to the existing shared KV namespace. However, the deployed JavaScript source retrieved from Cloudflare referenced `env.binding_kv` instead.

This is a live source/configuration drift. KV-dependent operations in those deployed versions may fail or fall back, depending on the handler's error handling. This audit does not establish that every request is failing.

## Deployment pipeline state

The guarded injector workflow exists in the repository. Its prior run stopped at the credential preflight because the GitHub `seo-production` environment did not provide `CLOUDFLARE_API_TOKEN`. The workflow therefore did not perform that deployment.

The agent and injector have separate deployment workflows. Both require their own successful preflight and post-deployment verification before being treated as healthy.

## Required controlled remediation

1. Confirm the GitHub `seo-production` environment has a newly rotated, least-privilege `CLOUDFLARE_API_TOKEN` secret. Do not place token values in source control, workflow logs, or chat.
2. Reconcile the deployed JavaScript with the repository's existing binding contract:
   - agent: `OVERRIDES`
   - injector: `SEO_OVERRIDES`
3. Preserve the existing D1, KV, AI, and secret bindings during any Worker upload or deployment.
4. Run the relevant build, test, and guarded deployment workflows.
5. Verify the live Worker settings and retrieve the deployed source again to confirm that the code and binding names agree.

## Explicit non-actions

This audit made no Cloudflare changes. It did not modify DNS, Worker routes, Worker versions, secrets, KV values, D1 data, queues, or resource identities. The legacy `plammih` route remains untouched pending a separate route-precedence assessment.

## Status

**Deployment remains blocked / unverified.** This document records the observed drift and the safe remediation sequence; it is not evidence that production has been repaired.
