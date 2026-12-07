import test from "node:test";
import assert from "node:assert/strict";
import { standardizeEmailFields } from "../src/lib/email-field-standardization.mjs";

test("renames email_kid to email and removes bemail_kid recursively", () => {
  const input = {
    email_kid: "primary@example.test",
    profile: {
      email_kid: "nested@example.test",
      bemail_kid: "must-not-survive@example.test",
      contacts: [
        { email_kid: "array@example.test", bemail_kid: true },
        { label: "unchanged" },
      ],
    },
    bemail_kid: "remove-me",
  };

  assert.deepEqual(standardizeEmailFields(input), {
    email: "primary@example.test",
    profile: {
      email: "nested@example.test",
      contacts: [
        { email: "array@example.test" },
        { label: "unchanged" },
      ],
    },
  });
});

test("preserves nulls, false values, and unrelated fields", () => {
  assert.deepEqual(standardizeEmailFields({
    email_kid: null,
    enabled: false,
    count: 0,
    optional: null,
  }), {
    email: null,
    enabled: false,
    count: 0,
    optional: null,
  });
});

test("fails closed when email and email_kid collide", () => {
  assert.throws(
    () => standardizeEmailFields({ account: { email: "canonical", email_kid: "legacy" } }),
    /Email field collision at \$\.account/,
  );
});

test("does not mutate the source object", () => {
  const input = { email_kid: "person@example.test", bemail_kid: "remove" };
  const output = standardizeEmailFields(input);
  assert.deepEqual(input, { email_kid: "person@example.test", bemail_kid: "remove" });
  assert.deepEqual(output, { email: "person@example.test" });
  assert.notEqual(output, input);
});

test("handles arrays and primitive JSON values", () => {
  assert.deepEqual(standardizeEmailFields([
    { email_kid: "one@example.test" },
    null,
    7,
    "value",
  ]), [
    { email: "one@example.test" },
    null,
    7,
    "value",
  ]);
});

test("rejects non-JSON object instances", () => {
  assert.throws(() => standardizeEmailFields({ createdAt: new Date() }), /Unsupported non-JSON object/);
});
