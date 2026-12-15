# Cloudflare KV Explorer

This standalone MCP Worker browses the `OVERRIDES` namespace already used by
`dunesub-seo-agent` and `dunesub-seo-injector`. It does not create a namespace.
Key listing and UTF-8 value reads are read-only. Writes and deletes are restricted
to `override:` keys and require `confirm: true`. Writes must be JSON objects with
non-empty `title` and/or `description` strings; agents should first inspect the
key and obtain approval for the exact change. Other keys, including stored assets,
cannot be changed through this Worker. Direct edits bypass the SEO agent's D1
proposal/change journal, so use its proposal approval workflow when an auditable
and reversible change is required.

## Configure and verify

Use the repository's existing SEO deployment to provision the shared namespace
and generate its local Wrangler configuration:

```powershell
npm run seo:deploy
npm run kv-explorer:configure
npm run kv-explorer:build
```

`kv-explorer:configure` reads the existing `OVERRIDES` namespace ID from the
ignored `services/seo-agent/wrangler.jsonc` and generates an ignored config for
this Worker. It fails if the binding is missing or ambiguous. The deployment
script also checks the live `dunesub-seo-agent` binding before publishing.

Set a separate, random `KV_EXPLORER_TOKEN` (at least 32 characters) in your
external secret manager. It must not be the Cloudflare API token or either SEO
agent token. Also create a `CLOUDFLARE_AUTOMATION_TOKEN` API token scoped to
the `dunesub-kv-explorer` Worker only, with permission to create Worker
versions and deployments. Keep it distinct from the deployment API token and
the MCP bearer token. It is stored as a Worker secret so the authenticated MCP
tools can reconcile this Worker's binding without being able to manage other
Workers or create/delete Cloudflare resources. Then deploy:

```powershell
$env:KV_EXPLORER_TOKEN = "<random token from your secret manager>"
$env:CLOUDFLARE_AUTOMATION_TOKEN = "<scoped Worker API token from your secret manager>"
npm run kv-explorer:deploy
```

The value is sent to Wrangler through a short-lived, access-restricted secrets
file and is never written to the repository or printed. Neither runtime secret
is passed to the Wrangler child process environment. Connect an MCP client
to `https://dunesub-kv-explorer.<your-workers.dev-subdomain>.workers.dev/mcp`
with `Authorization: Bearer <KV_EXPLORER_TOKEN>`. The worker exposes
`kv_list_keys`, `kv_get_value`, `kv_put_override`, and `kv_delete_override`,
plus `pipeline_inspect_bindings`, `pipeline_reconcile_bindings`,
`pipeline_run_e2e`, and `pipeline_e2e_canary`.

The pipeline tools inspect the active Explorer version and autonomously
reconcile only its `OVERRIDES` binding to the existing shared SEO namespace.
They inherit every other binding unchanged, create/deploy a Worker version
only when drift exists, and never create or delete Cloudflare resources.
`pipeline_run_e2e` then calls the deployed Worker to exercise the live KV
binding with a unique `__kv-explorer-e2e:` write/read/delete canary. The key
has a five-minute expiration fallback if deletion fails. These deployment and
temporary-write tools are marked destructive in MCP metadata; only expose the
MCP bearer token to trusted operators.

## Local checks

```powershell
npm run kv-explorer:test
npm run kv-explorer:build
```

`npm run kv-explorer:status` requires `CLOUDFLARE_API_TOKEN` and
`KV_EXPLORER_TOKEN`; it verifies live bindings and authenticated tool discovery
but does not need the automation token or mutate KV data.

The MCP endpoint is bearer-authenticated, rejects cross-origin requests, bounds
request and value sizes, and never enables CORS or shared caching. `/health`
returns only a generic liveness status.
