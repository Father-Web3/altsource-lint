import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const USER_AGENT = 'altsource-lint (+https://github.com/Father-Web3/altsource-lint)';

export class DownloadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DownloadError';
  }
}

/**
 * Download a URL to a temporary file.
 * @param {string} url
 * @param {{ maxBytes?: number, timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ file: string, cleanup: () => Promise<void> }>}
 */
export async function downloadToTemp(url, { maxBytes = 2 * 1024 ** 3, timeoutMs = 10 * 60 * 1000, fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new DownloadError(`Could not download ${url}: ${err.cause?.message ?? err.message}`);
  }
  if (!res.ok) throw new DownloadError(`Download failed with HTTP ${res.status}: ${url}`);
  const declared = Number(res.headers.get('content-length'));
  if (declared && declared > maxBytes) {
    throw new DownloadError(`${url} is ${declared} bytes, over the ${maxBytes}-byte download limit`);
  }
  if (!res.body) throw new DownloadError(`Empty response body: ${url}`);

  const dir = await mkdtemp(join(tmpdir(), 'altsource-lint-'));
  const file = join(dir, 'download.ipa');
  const cleanup = () => rm(dir, { recursive: true, force: true });
  let received = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (received > maxBytes) cb(new DownloadError(`${url} is over the ${maxBytes}-byte download limit`));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), limiter, createWriteStream(file));
  } catch (err) {
    await cleanup();
    throw err instanceof DownloadError ? err : new DownloadError(`Download of ${url} was interrupted: ${err.message}`);
  }
  return { file, cleanup };
}

/**
 * Fetch a text document (used to lint a source by URL).
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export async function fetchText(url, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw new DownloadError(`Could not fetch ${url}: ${err.cause?.message ?? err.message}`);
  }
  if (!res.ok) throw new DownloadError(`Fetching ${url} failed with HTTP ${res.status}`);
  return res.text();
}
