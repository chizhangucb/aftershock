import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import type { BlobStore } from './store';

export interface FsConfig {
  dir: string;
  secret: string;
  origin: string;
}

/** The route in this app that the fs driver's signed URLs point at. Under /api/v1, so the password gate lets it through: the signature is the credential. */
export const FS_ROUTE = '/api/v1/blobs/';
const TMP = '.incoming';

type Op = 'put' | 'get';
interface Claim {
  op: Op;
  key: string;
  /** Milliseconds since the epoch. */
  exp: number;
  size?: number;
  sha256?: string;
  contentType?: string;
}

const sign = (secret: string, c: Claim) =>
  createHmac('sha256', secret).update(JSON.stringify([c.op, c.key, c.exp, c.size ?? null, c.sha256 ?? null, c.contentType ?? null])).digest('hex');

function urlOf(config: FsConfig, c: Claim): string {
  const url = new URL(FS_ROUTE + c.key.split('/').map(encodeURIComponent).join('/'), config.origin);
  url.searchParams.set('op', c.op);
  url.searchParams.set('exp', String(c.exp));
  if (c.size !== undefined) url.searchParams.set('size', String(c.size));
  if (c.sha256) url.searchParams.set('sha256', c.sha256);
  if (c.contentType) url.searchParams.set('ct', c.contentType);
  url.searchParams.set('sig', sign(config.secret, c));
  return url.toString();
}

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
/**
 * The file a key names, or null for a key that could leave the store's directory.
 * The directory comes from the environment, so the bundler is told not to trace the reads below into the build.
 */
function pathOf(dir: string, key: string): string | null {
  const parts = key.split('/');
  if (parts.some((p) => !SEGMENT.test(p))) return null;
  return path.join(dir, ...parts);
}

const CONTENT_TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.parquet': 'application/vnd.apache.parquet' };

export function fsBlobStore(config: FsConfig): BlobStore {
  return {
    async signPut(key, { size, sha256, contentType, expires }) {
      const claim: Claim = { op: 'put', key, exp: expires.getTime(), size, sha256, contentType };
      return { url: urlOf(config, claim), method: 'PUT', headers: { 'content-type': contentType }, expiresAt: expires };
    },
    async signGet(key, { expires }) {
      return urlOf(config, { op: 'get', key, exp: expires.getTime() });
    },
    async head(key) {
      const file = pathOf(config.dir, key);
      const found = file ? await stat(/* turbopackIgnore: true */ file).catch(() => null) : null;
      return found?.isFile() ? { size: found.size } : null;
    },
    async delete(key) {
      const file = pathOf(config.dir, key);
      if (file) await rm(file, { force: true });
    },
    async list(prefix) {
      const entries = await readdir(/* turbopackIgnore: true */ config.dir, { recursive: true, withFileTypes: true }).catch(() => []);
      const found: { key: string; size: number }[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const file = path.join(entry.parentPath, entry.name);
        const key = path.relative(config.dir, file).split(path.sep).join('/');
        if (key.startsWith(prefix) && !key.startsWith(`${TMP}/`)) found.push({ key, size: (await stat(/* turbopackIgnore: true */ file)).size });
      }
      return found.sort((a, b) => a.key.localeCompare(b.key));
    },
  };
}

export interface FsAnswer {
  status: number;
  headers?: Record<string, string>;
  /** File bytes for a download; anything else is sent as JSON. */
  body?: ReadableStream | object;
}

const refuse = (status: number, error: string, reason: string): FsAnswer => ({ status, body: { error, reason } });
const BAD_SIGNATURE = 'The signature of this URL is not valid for this request.';

/** Checks the signature of a URL this driver made. Returns the claim it carries, or the refusal. */
function verify(secret: string, op: Op, key: string, query: URLSearchParams, now: number): Claim | FsAnswer {
  const size = query.get('size');
  const claim: Claim = {
    op,
    key,
    exp: Number(query.get('exp')),
    ...(size === null ? {} : { size: Number(size) }),
    ...(query.get('sha256') ? { sha256: query.get('sha256')! } : {}),
    ...(query.get('ct') ? { contentType: query.get('ct')! } : {}),
  };
  const given = Buffer.from(query.get('sig') ?? '', 'hex');
  const wanted = Buffer.from(sign(secret, claim), 'hex');
  if (query.get('op') !== op || given.length !== wanted.length || !timingSafeEqual(given, wanted)) return refuse(403, 'forbidden', BAD_SIGNATURE);
  if (!(claim.exp > now)) return refuse(403, 'expired', 'This URL has expired. Ask for a fresh one.');
  return claim;
}

class TooLong extends Error {}

/**
 * Takes the bytes of a signed PUT. They stream to a temporary file while their size and sha256 are computed,
 * and the file moves to its key only when both match what the URL was signed for.
 */
export async function fsReceive(config: Pick<FsConfig, 'dir' | 'secret'>, key: string, query: URLSearchParams, body: ReadableStream | null, now = Date.now()): Promise<FsAnswer> {
  const claim = verify(config.secret, 'put', key, query, now);
  if ('status' in claim) return claim;
  const file = pathOf(config.dir, key);
  if (!file || claim.size === undefined || !claim.sha256) return refuse(403, 'forbidden', BAD_SIGNATURE);
  if (!body) return refuse(400, 'empty_body', 'The upload has no body.');
  const expected = claim.size;

  const tmpDir = path.join(config.dir, TMP);
  await mkdir(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, randomBytes(12).toString('hex'));
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      // Stops a body longer than signed for before it fills the disk.
      if (size > expected) return done(new TooLong());
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as NodeWebStream), meter, createWriteStream(tmp));
  } catch (error) {
    await rm(tmp, { force: true });
    if (error instanceof TooLong) return refuse(422, 'size_mismatch', `The upload is longer than the ${expected} bytes this URL was signed for.`);
    return refuse(400, 'upload_cut_off', 'The upload stopped before the last byte arrived. Send it again.');
  }
  const sha256 = hash.digest('hex');
  if (size !== expected || sha256 !== claim.sha256) {
    await rm(tmp, { force: true });
    return size !== expected
      ? refuse(422, 'size_mismatch', `The upload has ${size} bytes, but this URL was signed for ${expected}.`)
      : refuse(422, 'hash_mismatch', `The sha256 of the uploaded bytes is ${sha256}, but this URL was signed for ${claim.sha256}.`);
  }
  await mkdir(path.dirname(file), { recursive: true });
  await rename(tmp, file);
  return { status: 200, body: { stored: true, size, sha256 } };
}

/** "bytes=0-99", "bytes=100-" or "bytes=-100" against a file of `size` bytes. Null when the range cannot be served. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

/** Answers a signed GET or HEAD, with 206 for a Range request. */
export async function fsServe(config: Pick<FsConfig, 'dir' | 'secret'>, key: string, query: URLSearchParams, range: string | null, withBody: boolean, now = Date.now()): Promise<FsAnswer> {
  const claim = verify(config.secret, 'get', key, query, now);
  if ('status' in claim) return claim;
  const file = pathOf(config.dir, key);
  const found = file ? await stat(/* turbopackIgnore: true */ file).catch(() => null) : null;
  if (!file || !found?.isFile()) return refuse(404, 'not_found', 'No file is stored at this URL.');
  const headers: Record<string, string> = {
    'accept-ranges': 'bytes',
    'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
    // The key holds the hash of the content, so what a URL answers never changes while it is valid.
    'cache-control': 'private, max-age=3600, immutable',
  };
  const stream = (start: number, end: number) => (withBody ? (Readable.toWeb(createReadStream(/* turbopackIgnore: true */ file, { start, end })) as unknown as ReadableStream) : undefined);
  if (range === null) return { status: 200, headers: { ...headers, 'content-length': String(found.size) }, body: found.size ? stream(0, found.size - 1) : undefined };
  const part = parseRange(range, found.size);
  if (!part) return { status: 416, headers: { ...headers, 'content-range': `bytes */${found.size}` } };
  return {
    status: 206,
    headers: { ...headers, 'content-length': String(part.end - part.start + 1), 'content-range': `bytes ${part.start}-${part.end}/${found.size}` },
    body: stream(part.start, part.end),
  };
}
