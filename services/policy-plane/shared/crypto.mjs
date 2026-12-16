const encoder = new TextEncoder();
export function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError("Plain JSON objects only.");
  return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
export function decodeB64Url(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid base64url.");
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (length !== undefined && bytes.length !== length) throw new RangeError("Invalid cryptographic byte length.");
  return bytes;
}
export async function digestHex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}
export function trustedKeys(raw) {
  if (typeof raw !== "string" || raw.length > 32768) throw new Error("Trusted key set is missing or oversized.");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) throw new Error("Trusted key set is empty.");
  for (const [id, key] of Object.entries(parsed)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error("Invalid key ID.");
    decodeB64Url(key, 32);
  }
  return parsed;
}
export async function verifyEd25519(statement, signature, keyId, keys) {
  try {
    const key = await crypto.subtle.importKey("raw", decodeB64Url(keys[keyId], 32), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, decodeB64Url(signature, 64), encoder.encode(canonicalJson(statement)));
  } catch { return false; }
}
