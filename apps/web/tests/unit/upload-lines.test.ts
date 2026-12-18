import { presignUrl } from '@vercel/blob';
import { describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../lib/server/blob/fs';
import { fileOf, loggedPuts, mustFileOf, redactSigned } from '../live/upload-lines';

const EPISODE = '0b6f6f0e-6f0a-4d2a-9d0e-1a2b3c4d5e6f';
const SHA = 'a'.repeat(64);
const FILE = `${EPISODE}/${SHA}/videos/top.mp4`;
const KEY = `episodes/${FILE}`;
const expires = new Date(Date.now() + 600_000);
const logged = (url: string, status = '200 OK') => `HTTP Request: PUT ${url} "HTTP/1.1 ${status}"`;

const fs = fsBlobStore({ dir: '/nonexistent', secret: 'unit-test-only', origin: 'http://127.0.0.1:4700' });

// The URLs the Vercel Blob driver hands out, built by the SDK call the driver makes. presignUrl is an HMAC and asks no server.
async function blobUrl(operation: 'put' | 'get') {
  const delegationToken = `${Buffer.from(JSON.stringify({ storeId: 'store_unittest', validUntil: expires.getTime(), operations: [operation], pathname: KEY })).toString('base64url')}.unit-test-only`;
  const token = { delegationToken, clientSigningToken: 'unit-test-only', validUntil: expires.getTime() } as Parameters<typeof presignUrl>[0];
  const put = { addRandomSuffix: false, allowOverwrite: true, allowedContentTypes: ['video/mp4'], maximumSizeInBytes: 10 };
  return (await presignUrl(token, { operation, pathname: KEY, access: 'private', ...(operation === 'put' ? put : {}) })).presignedUrl;
}

describe('the file a signed URL names', () => {
  it('is read from the path of an fs store URL', async () => {
    const put = await fs.signPut(KEY, { size: 10, sha256: SHA, contentType: 'video/mp4', expires });
    expect(put.url).toContain('/api/v1/blobs/episodes/');
    expect(fileOf(put.url)).toBe(FILE);
    expect(fileOf(await fs.signGet(KEY, { expires }))).toBe(FILE);
  });

  it('is read from the pathname parameter of a Vercel Blob PUT and the path of a Vercel Blob GET', async () => {
    const put = await blobUrl('put');
    expect(new URL(put).origin + new URL(put).pathname).toBe('https://vercel.com/api/blob/');
    expect(put).not.toContain('/episodes/');
    expect(fileOf(put)).toBe(FILE);
    const get = await blobUrl('get');
    expect(new URL(get).host).toBe('unittest.private.blob.vercel-storage.com');
    expect(fileOf(get)).toBe(FILE);
  });

  it('is null for a URL that names no episode file, and mustFileOf says what it met without the query values', () => {
    expect(fileOf('https://vercel.com/api/blob/?pathname=other%2Fthing&vercel-blob-signature=abc')).toBeNull();
    expect(fileOf('http://[')).toBeNull();
    expect(() => mustFileOf('https://vercel.com/api/blob/?pathname=other%2Fthing&vercel-blob-signature=abc', 'this logged PUT')).toThrow(
      'Cannot tell which file this logged PUT is for. Expected episodes/<episode>/<sha256>/<name> in the path or in the pathname parameter, got: https://vercel.com/api/blob/?pathname=…&vercel-blob-signature=…',
    );
  });
});

describe('the PUTs the uploader logged', () => {
  it('are the same files for both stores, in order, counting any 2xx and nothing else', async () => {
    const side = FILE.replace('top', 'side');
    const fsPut = (await fs.signPut(KEY, { size: 10, sha256: SHA, contentType: 'video/mp4', expires })).url;
    const lines = [
      'Uploading 3 episodes',
      logged('http://127.0.0.1:4700/api/v1/episodes/uploads', '200 OK').replace('PUT', 'POST'),
      logged(fsPut),
      logged((await blobUrl('put')).replace('top.mp4', 'side.mp4'), '201 Created'),
      logged(fsPut, '503 Service Unavailable'),
      logged(fsPut, '422 Unprocessable Entity'),
    ];
    expect(loggedPuts(lines)).toEqual([FILE, side]);
  });

  it('fail on a successful PUT they cannot place, naming its shape', () => {
    expect(() => loggedPuts([logged('https://storage.example.test/upload?id=7&token=abc')])).toThrow('got: https://storage.example.test/upload?id=…&token=…');
  });
});

describe('redaction of signed URLs', () => {
  it('removes the fs signature and the Vercel Blob delegation and signature, and keeps the file', async () => {
    const put = await blobUrl('put');
    const params = new URL(put).searchParams;
    const out = redactSigned(`${logged(put)}\n${await fs.signGet(KEY, { expires })}`);
    expect(out).not.toContain(params.get('vercel-blob-delegation'));
    expect(out).not.toContain(params.get('vercel-blob-signature'));
    expect(out).toContain('vercel-blob-delegation=…&vercel-blob-signature=… "HTTP/1.1 200 OK"');
    expect(out).toMatch(/&sig=…$/);
    expect(loggedPuts(out.split('\n'))).toEqual([FILE]);
  });
});
