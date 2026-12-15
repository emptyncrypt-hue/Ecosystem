# Cloudflare KV Explorer

The standalone [`services/kv-explorer`](../services/kv-explorer) Worker provides
a Streamable HTTP MCP interface for the Cloudflare KV namespace already shared
by `dunesub-seo-agent` and `dunesub-seo-injector`. It does not create or select a
different namespace. The deploy command verifies that the live SEO Worker and
the configured `dunesub-seo-overrides` namespace resolve to the same binding.

The MCP tools are:

- `kv_list_keys`: paginated key listing, optionally filtered by prefix.
- `kv_get_value`: bounded UTF-8 text reads; binary and values over 512 KiB are
  rejected.
- `kv_put_override`: writes only `override:` keys and requires `confirm: true`.
- `kv_delete_override`: deletes only `override:` keys and requires
  `confirm: true`.
- `pipeline_inspect_bindings`: compares the active Explorer version's
  `OVERRIDES` binding with the configured shared SEO namespace.
- `pipeline_reconcile_bindings`: creates and deploys a version only when the
  `OVERRIDES` binding has drifted; every other binding is inherited unchanged.
- `pipeline_run_e2e`: reconciles the binding and runs an end-to-end remote KV
  canary through the deployed Worker.
- `pipeline_e2e_canary`: writes, reads, and deletes a unique temporary
  `__kv-explorer-e2e:` key, with a five-minute expiry fallback.

Writes must remain JSON objects containing non-empty `title` and/or
`description` strings, matching the injector's existing KV contract. Direct
mutations bypass the SEO agent's D1 proposal/change journal. Use the existing
SEO proposal approval/revert workflow when a journaled and reversible change is
required.

The two mutation tools are marked destructive in MCP metadata. Agent clients
should inspect the exact key and obtain user approval before calling either with
`confirm: true`. Stored assets and other non-override keys cannot be modified by
this Worker.

## Local verification and deployment

Use Node.js 24 and install the existing Cloudflare tooling with
`npm run seo:install`. Generate the explorer's ignored Wrangler config from the
SEO Worker binding and build/test:

```powershell
npm run kv-explorer:test
npm run kv-explorer:build
```

For deployment, first ensure the shared namespace exists by running
`npm run seo:deploy`. Generate a separate random token of at least 32 characters
and store it in your external secret manager as `KV_EXPLORER_TOKEN`. It must be
different from `CLOUDFLARE_API_TOKEN`, `AGENT_TOKEN`, and `MCP_AGENT_TOKEN`.
Create a separate `CLOUDFLARE_AUTOMATION_TOKEN` scoped to the
`dunesub-kv-explorer` Worker, with only the permissions needed to create Worker
versions and deployments. It must differ from the deployment API token and the
MCP bearer token. The runtime token is stored as an encrypted Worker secret;
the pipeline API client has fixed account/Worker paths and refuses resource
creation/deletion. Then deploy with the deployment token and both runtime
tokens available in the process environment:

```powershell
$env:KV_EXPLORER_TOKEN = "<random token from your secret manager>"
$env:CLOUDFLARE_AUTOMATION_TOKEN = "<scoped token from your secret manager>"
npm run kv-explorer:deploy
```

The deployment script verifies the exact live namespace binding, runs a local
Wrangler dry run, publishes the separate Worker, and checks its generic
`/health` endpoint. It sends `KV_EXPLORER_TOKEN` to Wrangler using a
short-lived, access-restricted secrets file; the token is not written to the
repository or printed. The runtime secrets are removed from the Wrangler child
process environment. The Worker has no public data routes: all MCP operations
require `Authorization: Bearer <KV_EXPLORER_TOKEN>`. The endpoint is
`https://dunesub-kv-explorer.<workers.dev-subdomain>.workers.dev/mcp`.

`pipeline_run_e2e` may deploy a Worker version when it finds binding drift, then
calls the deployed MCP endpoint and validates a temporary remote KV write/read/
delete. It never deletes Cloudflare resources; a canary is also created with a
five-minute TTL as cleanup fallback. These pipeline operations are marked
destructive in MCP metadata because they can deploy a Worker version and write
temporary KV data.

Check live deployment with `CLOUDFLARE_API_TOKEN` and `KV_EXPLORER_TOKEN` set
(no runtime automation token is needed):
`npm run kv-explorer:status`. The status command checks the Cloudflare account's
existing KV and Worker bindings, authenticated MCP tool discovery, and the
Worker health endpoint; it does not read or modify KV values.
