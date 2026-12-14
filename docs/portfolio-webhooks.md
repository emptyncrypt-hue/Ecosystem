# plammih Business Solution Portfolio Webhooks

This integration supports signed events for `plamenrmihaylov-stack/plammih`.

## Repository-boundary protection

- Outbound receiver URLs must use HTTPS.
- The exact portfolio repository is allowlisted.
- Delivery bodies are HMAC-SHA256 signed with `sha256=<64 hex>`.
- Secrets must contain at least 32 characters and come only from environment variables or secret managers.
- No webhook secret is stored in source control or generated configuration.

## Environment

```text
DUNESUB_WEBHOOK_SECRET=<32-plus-character-secret>
PLAMMIH_WEBHOOK_URL=https://portfolio.example.com/webhooks/dunesub
```

## Delivery headers

- `Content-Type: application/json`
- `X-DuneSub-Event`
- `X-DuneSub-Signature: sha256=<hex>`

## Verification

Use the exact raw request body when validating `X-DuneSub-Signature`. Compare signature bytes with constant-time comparison. Reject missing signatures, non-SHA256 signatures, malformed repositories, replayed delivery IDs, and unsupported events.

## Activation

Webhook activation is not enabled by default. Configure the secret and HTTPS receiver before deploying or registering GitHub webhook delivery.
