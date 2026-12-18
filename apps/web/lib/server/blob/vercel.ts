import { BlobNotFoundError, del, head, issueSignedToken, list, presignUrl } from '@vercel/blob';
import type { BlobStore } from './store';

const ACCESS = 'private';

/**
 * The production driver, on Vercel Blob signed URLs (issueSignedToken + presignUrl).
 *
 * Proven against the real store by `checkStore` (./check.ts), which the predeploy step of every preview build runs: a presigned
 * PUT takes a plain HTTP PUT, `head` and `list` find the object by pathname, and a presigned GET answers a Range with 206.
 *
 * Unlike the fs driver it cannot check the sha256 of an upload: the store enforces the size limit and the content type,
 * and `head` reports the stored size, so only the size is compared when an episode ends.
 */
export function vercelBlobStore(): BlobStore {
  return {
    async signPut(key, { size, contentType, expires }) {
      const limits = { allowedContentTypes: [contentType], maximumSizeInBytes: size };
      const token = await issueSignedToken({ pathname: key, operations: ['put'], validUntil: expires.getTime(), ...limits });
      const { presignedUrl } = await presignUrl(token, { operation: 'put', pathname: key, access: ACCESS, addRandomSuffix: false, allowOverwrite: true, ...limits });
      return { url: presignedUrl, method: 'PUT', headers: { 'content-type': contentType }, expiresAt: expires };
    },
    async signGet(key, { expires }) {
      const token = await issueSignedToken({ pathname: key, operations: ['get'], validUntil: expires.getTime() });
      return (await presignUrl(token, { operation: 'get', pathname: key, access: ACCESS })).presignedUrl;
    },
    async head(key) {
      try {
        return { size: (await head(key)).size };
      } catch (error) {
        // The class, not its name: the package leaves `name` at "Error" on every error it throws.
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
    },
    async delete(key) {
      await del(key);
    },
    async list(prefix) {
      const found: { key: string; size: number }[] = [];
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor });
        found.push(...page.blobs.map((blob) => ({ key: blob.pathname, size: blob.size })));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return found;
    },
  };
}
