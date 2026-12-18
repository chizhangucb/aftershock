import { HttpError } from '../errors';
import { fsBlobStore } from './fs';
import { vercelBlobStore } from './vercel';

export interface PutGrant {
  url: string;
  method: 'PUT';
  /** Headers the client must send with the bytes. */
  headers: Record<string, string>;
  expiresAt: Date;
}

/**
 * Where episode files live. The app only signs URLs and asks what is stored; bytes travel between the client and the store.
 * A key holds the sha256 of its content, so a key that exists never changes what it holds.
 */
export interface BlobStore {
  signPut(key: string, options: { size: number; sha256: string; contentType: string; expires: Date }): Promise<PutGrant>;
  /** A URL that answers GET, with Range, until it expires. */
  signGet(key: string, options: { expires: Date }): Promise<string>;
  /** What is stored under a key, or null when nothing is. An object that is not there is an answer, never an error: a resumed upload asks about files that have not arrived. */
  head(key: string): Promise<{ size: number } | null>;
  /** Removes an object. One that is not there is not an error either. */
  delete(key: string): Promise<void>;
  /** Every stored object whose key starts with `prefix`. */
  list(prefix: string): Promise<{ key: string; size: number }[]>;
}

export const BLOB_ENV = {
  /** "fs" or "vercel-blob". */
  driver: 'AFTERSHOCK_BLOB_STORE',
  /** fs: the directory files are kept under. */
  dir: 'AFTERSHOCK_BLOB_DIR',
  /** fs: the secret that signs upload and download URLs. At least 32 characters. */
  secret: 'AFTERSHOCK_BLOB_SECRET',
} as const;

export class StorageUnconfigured extends HttpError {
  constructor(message: string) {
    super(503, 'storage_unconfigured', message);
  }
}

/** The fs driver's settings, or null on a deployment that is not set up for it. */
export function fsSettings(): { dir: string; secret: string } | null {
  const dir = process.env[BLOB_ENV.dir];
  const secret = process.env[BLOB_ENV.secret];
  return process.env[BLOB_ENV.driver] === 'fs' && dir && secret && secret.length >= 32 ? { dir, secret } : null;
}

/** The store this deployment is set up for. `origin` is the address the request came to; the fs driver's URLs point back at it. */
export function getBlobStore(origin: string): BlobStore {
  const driver = process.env[BLOB_ENV.driver];
  if (driver === 'fs') {
    const settings = fsSettings();
    if (!settings) throw new StorageUnconfigured(`The fs file store needs ${BLOB_ENV.dir} (a directory) and ${BLOB_ENV.secret} (at least 32 characters, it signs upload URLs).`);
    return fsBlobStore({ ...settings, origin });
  }
  if (driver === 'vercel-blob') return vercelBlobStore();
  throw new StorageUnconfigured(`${BLOB_ENV.driver} is not set to "fs" or "vercel-blob", so this deployment has no file store.`);
}
