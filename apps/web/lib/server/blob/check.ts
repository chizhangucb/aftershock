import { createHash, randomBytes } from 'node:crypto';
import type { BlobStore } from './store';

export interface StoreCheck {
  ok: boolean;
  /** Every object the check made lives under this prefix, and none is left when it ends. */
  prefix: string;
  steps: { step: string; ok: boolean; detail: string }[];
}

const CONTENT_TYPE = 'application/octet-stream';

/**
 * Sends one small object through a file store the way the ingest protocol does and takes it out again:
 * signed PUT, head, signed GET whole and by Range, list, delete. Nothing in the answer is a credential.
 * `headers` adds what a request to `url` needs beyond the signature, such as a deployment protection bypass.
 */
export async function checkStore(store: BlobStore, prefix: string, headers: (url: string) => Record<string, string> = () => ({})): Promise<StoreCheck> {
  const bytes = randomBytes(1024);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const key = `${prefix}${sha256}/check.bin`;
  const expires = new Date(Date.now() + 5 * 60_000);
  const steps: StoreCheck['steps'] = [];
  const step = async (name: string, run: () => Promise<[boolean, string]>) => {
    if (steps.some((s) => !s.ok)) return;
    try {
      const [ok, detail] = await run();
      steps.push({ step: name, ok, detail });
    } catch (error) {
      steps.push({ step: name, ok: false, detail: `${(error as Error).name}: ${(error as Error).message}` });
    }
  };

  try {
    await step('head before upload', async () => {
      const found = await store.head(key);
      return [found === null, found ? `an object of ${found.size} bytes is already there` : 'nothing stored'];
    });
    await step('upload through a signed PUT', async () => {
      const grant = await store.signPut(key, { size: bytes.length, sha256, contentType: CONTENT_TYPE, expires });
      const response = await fetch(grant.url, { method: grant.method, headers: { ...grant.headers, ...headers(grant.url) }, body: bytes });
      return [response.ok, `HTTP ${response.status}`];
    });
    await step('head after upload', async () => {
      const found = await store.head(key);
      return [found?.size === bytes.length, found ? `${found.size} bytes` : 'nothing stored'];
    });
    await step('read through a signed GET', async () => {
      const url = await store.signGet(key, { expires });
      const response = await fetch(url, { headers: headers(url) });
      const got = Buffer.from(await response.arrayBuffer());
      return [response.status === 200 && got.equals(bytes), `HTTP ${response.status}, ${got.length} bytes, ${got.equals(bytes) ? 'identical' : 'different'}`];
    });
    await step('read a Range through a signed GET', async () => {
      const url = await store.signGet(key, { expires });
      const response = await fetch(url, { headers: { ...headers(url), range: 'bytes=100-199' } });
      const got = Buffer.from(await response.arrayBuffer());
      return [response.status === 206 && got.equals(bytes.subarray(100, 200)), `HTTP ${response.status}, ${got.length} bytes, content-range ${response.headers.get('content-range')}`];
    });
    await step('list by prefix', async () => {
      const found = await store.list(prefix);
      return [found.length === 1 && found[0].key === key && found[0].size === bytes.length, `${found.length} object(s)`];
    });
  } finally {
    const failed = steps.some((s) => !s.ok);
    await store.delete(key).catch(() => {});
    if (!failed) {
      await step('delete', async () => {
        const found = await store.head(key);
        return [found === null, found ? 'still stored' : 'gone'];
      });
      await step('list after delete', async () => {
        const found = await store.list(prefix);
        return [found.length === 0, `${found.length} object(s)`];
      });
    }
  }
  return { ok: steps.every((s) => s.ok), prefix, steps };
}
