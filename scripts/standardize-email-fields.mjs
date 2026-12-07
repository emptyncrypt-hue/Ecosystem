#!/usr/bin/env node
import { standardizeEmailFields } from "../src/lib/email-field-standardization.mjs";

let input = "";
for await (const chunk of process.stdin) input += chunk;

if (!input.trim()) {
  process.stderr.write("Provide one JSON value on stdin.\n");
  process.exitCode = 2;
} else {
  try {
    const parsed = JSON.parse(input);
    const standardized = standardizeEmailFields(parsed);
    process.stdout.write(`${JSON.stringify(standardized, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Email field standardization failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
