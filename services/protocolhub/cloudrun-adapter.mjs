#!/usr/bin/env node
// Cloud Run terminates public TLS at its trusted Google Front End.
// This adapter is intentionally HTTP only inside the Cloud Run container.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProtocolHubHandler } from './server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function main() {
  if (!process.env.K_SERVICE) {
    throw new Error('Cloud Run adapter refuses to start outside Cloud Run (K_SERVICE is missing).');
  }
  const configPath = process.env.PROTOCOLHUB_CONFIG ?? path.join(ROOT, 'config/protocolhub.json');
  const schemaPath = process.env.PROTOCOLHUB_IDENTITY_SCHEMA_FILE;
  if (!schemaPath) throw new Error('PROTOCOLHUB_IDENTITY_SCHEMA_FILE is required; startup fails closed.');
  const [configText, schemaText] = await Promise.all([
    readFile(configPath, 'utf8'),
    readFile(schemaPath, 'utf8')
  ]);
  const config = JSON.parse(configText);
  const schema = JSON.parse(schemaText);
  const handler = createProtocolHubHandler({ config, schema });
  const port = Number(process.env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');

  // Do not trust X-Forwarded-Proto or other client-supplied forwarding headers.
  // HTTPS is provided by Cloud Run's TLS-terminating ingress; the service must
  // be deployed with ingress=internal-and-cloud-load-balancing and IAM auth.
  const server = createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'INTERNAL_ERROR' }));
      } else {
        res.destroy();
      }
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  server.listen(port, '0.0.0.0');
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch(error => {
  process.stderr.write(`ProtocolHub Cloud Run startup blocked: ${error.message}\n`);
  process.exitCode = 1;
});
