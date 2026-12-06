/**
 * Canonicalize legacy email fields in JSON-compatible values.
 *
 * - email_kid becomes email, preserving its value.
 * - bemail_kid is removed entirely.
 * - Conflicting email and email_kid properties fail closed.
 */
export function standardizeEmailFields(value, currentPath = "$") {
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    return value.map((item, index) => standardizeEmailFields(item, `${currentPath}[${index}]`));
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`Unsupported non-JSON object at ${currentPath}.`);
  }

  if (Object.hasOwn(value, "email") && Object.hasOwn(value, "email_kid")) {
    throw new Error(`Email field collision at ${currentPath}: both email and email_kid are present.`);
  }

  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "bemail_kid") continue;

    const canonicalKey = key === "email_kid" ? "email" : key;
    const childPath = `${currentPath}.${canonicalKey}`;
    Object.defineProperty(output, canonicalKey, {
      value: standardizeEmailFields(child, childPath),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return output;
}
