# DuneSub SEO Worker Correlation and Performance Audit

**Date:** 2026-12-16  
**Repository:** `emptyncrypt-hue/Ecosystem`, PR #50  
**Cloudflare account scope:** connected account; read-only observability inspection  
**Decision:** Existing SEO automation is active, but framework-level correlation is incomplete. Keep production promotion on HOLD.

## Executive summary

- Inspected deployed Workers `plammih`, `dunesub-seo-agent`, `dunesub-seo-injector`, and `plammih-portfolio`, their architecture, active versions, bindings, schedules, routes, and observability.
- Logs and traces are enabled on all four inspected Workers. Existing deployments are assigned 100% traffic; this is not evidence of a new release.
- The `plammih` orchestrator has an existing daily cron schedule (`0 6 * * *`), consumes and produces `seo-agent-drafts`, has a dead-letter queue, and binds AI, D1, KV, and a Durable Object. It calls `dunesub-seo-injector`. No schedule or binding was changed.
- Seven-day Cloudflare observability usage reports 6,201 events across datasets/services. This is an observability event count, not a count of unique HTTP requests.
- Agent-specific trace discovery returned zero traces for the last 24 hours, despite request/event logs for the SEO agent. This prevents end-to-end attribution of agent decisions and downstream framework responses.
- No telemetry service or stable correlation mapping for the repository's submerged-object/correlated-object test frameworks was identified in the inspected Cloudflare datasets. Their responses cannot currently be asserted as correlated with SEO agent runs.

## Performance and response observations

Seven-day Workers telemetry query, grouped by service and HTTP response status:

| Worker | HTTP status | Events | Average wall time | p95 wall time | Average CPU |
|---|---:|---:|---:|---:|---:|
| dunesub-seo-injector | 200 | 220 | 298 ms | 770 ms | 1.24 ms |
| dunesub-seo-injector | 403 | 325 | 145 ms | 281 ms | 1.10 ms |
| dunesub-seo-injector | 404 | 125 | 282 ms | 567 ms | 1.22 ms |
| dunesub-seo-injector | 301 | 32 | 246 ms | 573 ms | 1.25 ms |
| dunesub-seo-injector | 302 | 18 | 170 ms | 254 ms | 1.00 ms |
| dunesub-seo-injector | 429 | 16 | 337 ms | 337 ms | 1.00 ms |
| dunesub-seo-agent | 200 | 54 | 1.54 ms | 3 ms | 1.17 ms |
| plammih-portfolio | 404 | 111 | 5.16 ms | 10 ms | 1.41 ms |

These are sampled/aggregated Worker event measurements, not browser Core Web Vitals, origin TTFB, or full user-perceived latency. The SEO agent's low Worker execution time does not measure external AI inference latency or the time until a draft is consumed and published.

The `plammih` orchestrator also emitted status-0 events for queue/cron work. Sampled events identify `seo-agent-drafts` queue processing with 2.2–8.7 seconds wall time and the daily cron with 2.2 seconds wall time; outcomes were `ok`. These are non-HTTP events and must not be interpreted as HTTP failures. Their CPU use was low (0–17 ms in the sampled records), indicating time is predominantly waiting on asynchronous work or dependencies; trace spans are needed to identify which dependency.

## Security and SEO response findings

1. **Credential-path reconnaissance is being denied.** Sampled injector requests included probes for GCP application-default credentials, Firebase/GCP service-account JSON, PHP info endpoints, private-key paths, and environment/config files. The observed credential-path request returned 403; sampled non-existent file paths returned 404. One cluster shared an ASN and browser-like user agent while probing multiple credential filenames. This pattern is consistent with automated reconnaissance, but attribution to a specific actor is not established.
2. **Known scanner traffic is visible.** A request for `/.well-known/security.txt` carried a Palo Alto Cortex Xpanse scanning user agent and received 404. Consider publishing a minimal security.txt with a monitored security contact if that is part of the site's disclosure policy; do not expose internal contacts or infrastructure details.
3. **Rate limiting may affect crawlers.** The 7-day injector aggregate includes 16 HTTP 429 responses. A sampled 429 included a `ChatGPT-User/1.0` user agent on `/appointments`; this alone does not establish whether the crawler was legitimate or whether the response is harmful to indexing. Review rate-limit rules and verify verified-bot handling before changing policy.
4. **Sitemap delivery is observed.** A sampled `GET /sitemap.xml` returned 200. This is a positive endpoint check, not proof that every sitemap URL is canonical, indexable, or current.
5. **404s need route ownership review.** Repeated 404s for security/credential/config paths appear to be probe traffic, while other 404s may be normal crawler discovery. Do not blanket-convert 404s to 200 or redirect them to the homepage; validate route intent first.

## Correlation assessment

- Worker request events include `requestId`, `traceId`, `rayId`, script version, path, status, wall time, and CPU time.
- The Cloudflare Agent Traces endpoint returned zero Agent traces in the last 24 hours. Consequently, no verified chain currently links an SEO prompt/agent run → queue message → D1/KV state → injector response → submerged-framework test result.
- The `plammih` queue and cron logs show activity, but the inspected events do not include a shared business correlation key tying a specific draft to a specific injector response or framework assertion.
- Framework-level correlation is therefore **NOT VERIFIED**, not failed. Required instrumentation: immutable `correlation_id` / `draft_id` propagated through queue payload, agent span, D1 record, injector request/response, and submerged-framework test result; record manifest digest and Git commit; redact secrets and personal data.

## Recommended actions

1. Add OpenTelemetry Agent spans around `invoke_agent`, model calls, tool calls, queue publish/consume, D1/KV reads/writes, and injector fetches. Propagate a stable `correlation_id` and `draft_id`; assert they survive retries and dead-letter handling.
2. Add a read-only reconciliation job that compares generated SEO draft IDs with injector responses and submerged-framework test receipts. Missing or mismatched evidence should produce HOLD, never auto-publish.
3. Inspect the 429 policy for verified crawlers and distinguish verified bot traffic from spoofed user-agent strings. Keep abuse controls in place until request evidence supports a change.
4. Review whether `/.well-known/security.txt` should be published and verify sitemap URLs/canonical metadata with a dedicated crawler test.
5. Add route-level response assertions for expected 200/3xx/404 behavior and latency budgets. Track p50/p95/p99 wall time separately from CPU time and from browser Core Web Vitals.
6. Continue investigating why Royal Smoke fails before jobs materialize. Do not treat other green workflows as a substitute.

## GitHub PR and release status

At inspected PR head `f018f4d7a7146ba2d657b6666db890f31c7c150e`:
- Integration run `49791544765` — success.
- End-to-end run `49791545051` — success.
- Cloud identity run `49791544931` — success.
- Royal Smoke run `49791542243` — failure; GitHub returned an empty job list and no job-level logs.

PR #50 remains open and draft. Independent reviews: none. The authenticated GitHub identity is the PR author, so no self-approval was submitted. No Worker code deployment, route/binding/schedule/DNS mutation, D1/KV data mutation, GCP mutation, or chain transaction was performed during this audit.

**Release disposition: HOLD / NO-GO.** Existing SEO automation is scheduled and deployed, but end-to-end agent-to-framework correlation and Royal Smoke evidence remain outstanding.
