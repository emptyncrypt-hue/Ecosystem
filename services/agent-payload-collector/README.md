# Agent Payload Collector — Policy 1.5.2

Local, loopback-only Ethereum JSON-RPC read collector for Foundry Anvil.

## Safety

- Binds only to `127.0.0.1`.
- Dry-run mode remains active.
- The kill switch remains active.
- Signing and transaction submission methods are denied.
- Only the configured wallet address may be queried.
- The upstream is a local Anvil instance on port `8546`.
- No private keys are imported or generated.

## Wallet

Read-only allowlist: `0x5D57905D2b0d57f70B6dB285C2df0760E9cB9eAf`

## Commands

```powershell
npm run agent-payload:test
npm run agent-payload:start
```

The collector serves `GET /health` and `POST /rpc` on `http://127.0.0.1:8545`.

## Portfolio webhook integration

Set `DUNESUB_WEBHOOK_SECRET` and `PLAMMIH_WEBHOOK_URL`, then set `webhook.enabled` to `true` in the collector configuration.

- `POST /webhooks/github` accepts signed GitHub-style events only for `plamenrmihaylov-stack/plammih`.
- `POST /webhooks/deliver` sends a signed HTTPS event to the configured portfolio receiver.
- `GET /health/webhook` reports webhook activation and repository scope.

Outbound delivery uses HMAC-SHA256 and rejects plaintext HTTP targets. See [the portfolio webhook guide](../../docs/portfolio-webhooks.md).
