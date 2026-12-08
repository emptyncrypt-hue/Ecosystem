#!/usr/bin/env node
import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Use Node's native test runner so each test file gets an isolated test process.
// Directly importing every suite into one process can leave asynchronous work
// from one suite alive while later suites are running.
const root = dirname(fileURLToPath(import.meta.url));
const directory = join(root, '..', 'test');
const files = (await readdir(directory, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
  .map(entry => join(directory, entry.name))
  .sort();
if (files.length === 0) throw new Error('No test suites were found.');

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: join(root, '..'),
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
