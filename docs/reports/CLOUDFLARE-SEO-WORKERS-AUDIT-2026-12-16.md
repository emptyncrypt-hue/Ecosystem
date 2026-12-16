# Cloudflare SEO Workers — runtime correlation audit

**Audit date:** 2026-12-16  
**Observation window:** 2026-12-15 12:13 UTC to 2026-12-16 12:13 UTC (rolling 24 hours; query timestamps recorded by Cloudflare)  
**Scope:** `dunesub-seo-agent`, `dunesub-seo-injector`, `plammih-portfolio`, and the related `plammih` service label  
**Method:** read-only Cloudflare Workers architecture inspection, Observability usage, telemetry key discovery, aggregate telemetry queries, and retained OpenTelemetry trace summaries.  
**Change boundary:** no Worker code, routes, bindings, traffic allocations, DNS, WAF rules, rate limits, D1/KV data, or deployment versions were changed by this audit.

## Executive disposition

**Operational observation: PARTIAL / SECURITY INVESTIGATION REQUIRED.** All three named Workers have logs and traces enabled and deployed versions assigned 100% traffic in the inspected configuration. That proves deployment allocation and observability configuration, not end-to-end SEO correctness.

The 24-hour Cloudflare telemetry window contained **1,746 Worker request events** for the four service labels in scope. The dominant response pattern is automated reconnaissance against sensitive-file and legacy-framework paths, predominantly returned as 403 or 404. Two 429 responses were observed. No events matched the explicit `$metadata.error exists` filter in the Cloudflare Workers dataset during this window; this is not proof that all application-level failures are absent.

## Response correlation

| Service label | Request events | 200 | 302 | 403 | 404 | 429 | Status 0 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `dunesub-seo-agent` | 34 | 34 | 0 | 0 | 0 | 0 | 0 |
| `dunesub-seo-injector` | 568 | 20 | 16 | 386 | 136 | 2 | 8 |
| `plammih-portfolio` | 1,139 | 0 | 0 | 0 | 1,139 | 0 | 0 |
| `plammih` | 5 | 0 | 0 | 0 | 0 | 0 | 5 |
| **Total** | **1,746** | **54** | **16** | **386** | **1,275** | **2** | **13** |

- 404 responses: 1,275 / 1,746 (73.0%).
- 403 responses: 386 / 1,746 (22.1%).
- 200 responses: 54 / 1,746 (3.1%).
- 302 responses: 16 / 1,746 (0.9%).
- 429 responses: 2 / 1,746 (0.1%).
- Status 0: 13 / 1,746 (0.7%); the telemetry does not establish a completed HTTP response for these events.

The 403/404 path samples include probes for environment files, Git metadata, cloud credential files, database/config backups, PHP information endpoints, and other legacy framework/admin artifacts. Examples were seen against both the SEO injector and portfolio Worker. The injector's 403 responses indicate those sampled requests were denied; the portfolio's 404 responses indicate those requested paths were not found. Neither status alone proves that all sensitive resources are inaccessible at every origin or route, so origin/static-asset exposure still requires a separate verification pass.

## Latency and CPU telemetry

The aggregate performance query returned CPU/wall-time measurements for **347 events with those fields present** (312 injector, 23 portfolio, 8 SEO agent, 4 plammih). These are a telemetry subset and must not be presented as the full request population.

| Service label | Samples | Average CPU ms | P95 CPU ms | P99 CPU ms | Average wall ms | P95 wall ms |
|---|---:|---:|---:|---:|---:|---:|
| `dunesub-seo-injector` | 312 | 1.13 | 2 | 4 | 213.5 | 475 |
| `plammih-portfolio` | 23 | 1.52 | 2 | 3 | 5.0 | 12 |
| `dunesub-seo-agent` | 8 | 1.25 | 1 | 1 | 1.25 | 2 |
| `plammih` | 4 | 5.25 | 17 | 17 | 5,156.5 | 8,675 |

The `plammih` wall-time result is an outlier but has only four samples; investigate with a larger window and trace correlation before treating it as a stable regression. Injector wall time is materially higher than its CPU time, suggesting time spent awaiting I/O or upstream work rather than CPU saturation; correlate with span detail and D1/KV/AI dependencies before tuning.

## Trace and automation findings

- The generic OpenTelemetry trace query returned trace summaries for the SEO injector, including repeated reconnaissance requests against sensitive-file and legacy PHP paths, with 403/404 outcomes.
- The dedicated Agent Traces endpoint returned **zero Agent-specific traces** for the three named Worker service filters in the same 24-hour window. OTel traces exist, but GenAI/Agent-specific trace coverage is not demonstrated.
- No saved Cloudflare Observability queries were present in the account at audit time.
- The architecture inspection confirmed the deployed SEO agent/injector and portfolio Worker configurations and relationships. It did not establish a fresh SEO content-generation run, content-quality acceptance, indexing outcome, or a successful scheduled trigger execution.

## Recommended remediation

1. **Security first:** inspect Cloudflare Security Events/WAF analytics for the correlated reconnaissance window. Confirm managed rules and narrowly scoped path protections cover sensitive-file patterns and legacy framework probes. Avoid broad bot blocking that could disrupt verified search crawlers.
2. **Origin assurance:** verify that no origin, static-asset bucket, Pages deployment, alternate hostname, or bypass route can serve environment files, Git metadata, credential/config backups, database dumps, or PHP diagnostic files. Check response bodies and cache behavior, not just status codes.
3. **Portfolio 404 hygiene:** separate expected scanner 404s from legitimate missing assets/routes. Verify the favicon and expected SEO endpoints (robots.txt, sitemap.xml, canonical metadata, security.txt if intentionally published) and add explicit tests for expected status/content.
4. **Rate-limit review:** inspect the two injector 429 events and determine whether they are protective responses to scanning or affect legitimate clients. Preserve verified crawler access.
5. **Agent observability:** add/verify Agent SDK trace emission and stable correlation identifiers across SEO agent → injector → D1/KV/AI dependencies. Require trace IDs, status, duration, and outcome on accepted automation runs.
6. **Performance follow-up:** expand the sample window for `plammih`, correlate its four high wall-time observations with OTel span events, and measure dependency wait time before changing CPU/runtime settings.
7. **SEO acceptance:** add a non-production dry-run that checks representative page responses, title/description/canonical tags, robots directives, sitemap validity, schema markup, and override provenance; persist a machine-readable result artifact.

## Release / deployment decision

**No production mutation was performed.** Existing Worker traffic allocations and configuration were left unchanged. This audit does not certify end-to-end SEO correctness, does not authorize a Worker deployment or WAF/rate-limit change, and does not change PR #50's independent review requirement.

**Decision: HOLD for SEO promotion until origin exposure checks, Agent trace coverage, expected-route tests, and an independently reviewed change set are complete.**


## Ordered p99 metrics stream — implementation

The PR branch now includes an agent-consumable telemetry export:

- `scripts/seo-p99-metrics.mjs` converts Cloudflare Worker event samples into privacy-minimized JSON Lines (JSONL), one record per Worker service, ordered by stable sequence and service name.
- `schemas/seo-worker-performance.schema.json` defines the versioned `dunesub.seo.worker-performance.v1` record contract.
- `test/seo-p99-metrics.test.mjs` covers deterministic nearest-rank p99, Pearson CPU/wall-time correlation, ordering, privacy redaction, and fail-closed sample validity.
- `.github/workflows/seo-p99-telemetry.yml` provides a manually dispatched Cloudflare telemetry export for 6/24/72-hour windows. It queries each Worker independently, emits p50/p95/p99 CPU and wall time, paired-sample count, response-status distribution, worker-version provenance and Pearson's r, then uploads a 14-day JSONL artifact named `dunesub-seo-p99-<run_id>`.

**Validity rule:** default minimum is 1,000 paired CPU/wall-time observations per service. Below that threshold, the record is still emitted with `p99Valid=false` and the workflow fails its final validity gate. This prevents low-volume p99 values from being silently treated as reliable. The percentile is nearest-rank empirical p99; it is not a population confidence interval. Pearson's r is descriptive correlation, not evidence that CPU time causes wall time.

**Privacy:** the stream deliberately excludes request URLs, headers, cookies, client IPs, raw request bodies and query strings. Raw Cloudflare response data remains only in the ephemeral runner temp directory and is not uploaded as an artifact.

**Consumer boundary:** the JSONL artifact is the ordered handoff interface for downstream SEO/agent workflows. This implementation does not publish to the Cloudflare Queue or mutate Worker bindings; a Queue publisher requires a separately reviewed authenticated producer/consumer binding and schema compatibility check.

**Merge gate:** p99 evidence is not a substitute for the Royal Smoke gate, SEO correctness tests, independent review, or deployment authorization. A p99 validity failure is a HOLD, not a bypassable warning.
