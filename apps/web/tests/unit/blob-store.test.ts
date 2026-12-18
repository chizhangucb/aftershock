import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sdk from '@vercel/blob';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fsBlobStore } from '../../lib/server/blob/fs';
import type { BlobStore } from '../../lib/server/blob/store';
import { vercelBlobStore } from '../../lib/server/blob/vercel';

// The calls that reach Vercel are replaced; the error classes are the package's own, so a missing object looks here as it does there.
vi.mock('@vercel/blob', async (original) => ({ ...(await original<typeof import('@vercel/blob')>()), head: vi.fn(), del: vi.fn(), list: vi.fn() }));

const KEY = `episodes/0b6f6f0e-6f0a-4d2a-9d0e-1a2b3c4d5e6f/${'a'.repeat(64)}/frames.parquet`;
const MISSING = KEY.replace('frames.parquet', 'videos/top.mp4');
const BYTES = randomBytes(1234);
const PREFIX = KEY.slice(0, KEY.indexOf('/', 'episodes/'.length) + 1);

const dir = mkdtempSync(path.join(tmpdir(), 'aftershock-blob-contract-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const drivers: Record<string, () => BlobStore> = {
  fs: () => {
    mkdirSync(path.dirname(path.join(dir, KEY)), { recursive: true });
    writeFileSync(path.join(dir, KEY), BYTES);
    return fsBlobStore({ dir, secret: 'unit-test-only', origin: 'http://127.0.0.1:4700' });
  },
  'vercel-blob': () => {
    vi.mocked(sdk.head).mockImplementation(async (key) => {
      if (key !== KEY) throw new sdk.BlobNotFoundError();
      return { size: BYTES.length } as sdk.HeadBlobResult;
    });
    // "A delete action won't throw if the blob url doesn't exist" (Vercel Blob SDK reference, del()).
    vi.mocked(sdk.del).mockResolvedValue(undefined);
    // Two pages, as the store answers a prefix with more objects than one page holds.
    vi.mocked(sdk.list).mockImplementation(async (options) => {
      if (options?.prefix !== PREFIX) return { blobs: [], hasMore: false } as unknown as sdk.ListBlobResult;
      return (options.cursor ? { blobs: [{ pathname: KEY, size: BYTES.length }], hasMore: false } : { blobs: [], hasMore: true, cursor: 'next' }) as unknown as sdk.ListBlobResult;
    });
    return vercelBlobStore();
  },
};

describe.each(Object.keys(drivers))('the %s file store', (name) => {
  let store: BlobStore;
  beforeEach(() => {
    vi.mocked(sdk.head).mockReset();
    vi.mocked(sdk.del).mockReset();
    vi.mocked(sdk.list).mockReset();
    store = drivers[name]();
  });

  it('says how large a stored object is', async () => {
    expect(await store.head(KEY)).toEqual({ size: BYTES.length });
  });

  it('answers null for an object that is not stored: not found is a value, never an exception', async () => {
    expect(await store.head(MISSING)).toBeNull();
  });

  it('lists the objects under a prefix, and none under a prefix nothing was stored at', async () => {
    expect(await store.list(PREFIX)).toEqual([{ key: KEY, size: BYTES.length }]);
    expect(await store.list('episodes/none/')).toEqual([]);
  });

  it('deletes an object that is not stored without complaint', async () => {
    await expect(store.delete(MISSING)).resolves.toBeUndefined();
  });
});

describe('the vercel-blob file store, when Vercel answers with anything but not found', () => {
  it.each([
    ['the service is down', () => new sdk.BlobServiceNotAvailable()],
    ['the store is gone', () => new sdk.BlobStoreNotFoundError()],
    ['access is refused', () => new sdk.BlobAccessError()],
    ['an error that only carries the name', () => Object.assign(new Error('not ours'), { name: 'BlobNotFoundError' })],
  ])('lets the error through: %s', async (_what, make) => {
    const error = make();
    vi.mocked(sdk.head).mockReset().mockRejectedValue(error);
    await expect(vercelBlobStore().head(KEY)).rejects.toBe(error);
  });
});
