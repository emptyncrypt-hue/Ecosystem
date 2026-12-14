import { webcrypto } from 'node:crypto';

const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 32;

export async function asyncSha256(data) {
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
    throw new TypeError('SHA-256 input must be an ArrayBuffer or typed-array view.');
  }
  const bytes = data instanceof ArrayBuffer
    ? data
    : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const digest = new Uint8Array(await webcrypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function mapLimit(items, concurrency = DEFAULT_CONCURRENCY, mapper) {
  if (!Array.isArray(items)) throw new TypeError('Items must be an array.');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new RangeError(`Concurrency must be an integer from 1 to ${MAX_CONCURRENCY}.`);
  }
  if (typeof mapper !== 'function') throw new TypeError('Mapper must be a function.');
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}

export const DEFAULT_HASH_CONCURRENCY = DEFAULT_CONCURRENCY;
