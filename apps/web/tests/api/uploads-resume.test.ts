import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as sdk from '@vercel/blob';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Principal } from '../../lib/server/auth';
import { vercelBlobStore } from '../../lib/server/blob/vercel';
import { endEpisodeRequest, startEpisodeRequest, uploadsRequest } from '../../lib/server/ingest/contract';
import { Refused, endEpisode, requestUploads, startEpisode } from '../../lib/server/repo/episodes';
import { createSeededDatabase, type TestDatabase } from '../server/database';

// The resume path of the ingest protocol on the Vercel Blob driver, against a real Postgres. Vercel itself is replaced by a store in
// memory that behaves as the SDK documents: `head` of an object that is not there throws the package's own BlobNotFoundError.
// A presigned URL is still made by the SDK's presignUrl, which is an HMAC and asks no server.
const held = new Map<string, number>();
vi.mock('@vercel/blob', async (original) => {
  const real = await original<typeof import('@vercel/blob')>();
  return {
    ...real,
    head: vi.fn(async (key: string) => {
      const size = held.get(key);
      if (size === undefined) throw new real.BlobNotFoundError();
      return { size };
    }),
    del: vi.fn(async (key: string) => void held.delete(key)),
    issueSignedToken: vi.fn(async (options: { pathname: string; operations: string[]; validUntil: number }) => ({
      delegationToken: `${Buffer.from(JSON.stringify({ storeId: 'store_unittest', ...options })).toString('base64url')}.unit-test-only`,
      clientSigningToken: 'unit-test-only',
      validUntil: options.validUntil,
    })),
  };
});

const STATION = 'so101-01';
const TASK = 'Pick up the tube by the cap and lift it';
const file = (name: string) => {
  const bytes = randomBytes(2000);
  return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), content_type: name.endsWith('.mp4') ? 'video/mp4' : 'application/vnd.apache.parquet' };
};
/** What a client's PUT to a presigned URL leaves in the store: the object under the pathname the URL carries. */
const putTo = (url: string, size: number) => held.set(new URL(url).searchParams.get('pathname')!, size);

let database: TestDatabase;
let principal: Principal;
beforeAll(async () => {
  database = await createSeededDatabase();
  const [company] = await database.query<{ id: string; name: string }>(`select c.id, c.name from company c join station s on s.company_id = c.id where s.name = $1`, [STATION]);
  principal = { company, stations: await database.query<{ id: string; name: string }>(`select id, name from station where company_id = $1`, [company.id]) };
});
afterAll(() => database.drop());

async function started() {
  const id = randomUUID();
  const start = startEpisodeRequest.parse({
    id, station: STATION, task: TASK, fps: 30, cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'side', width: 640, height: 480 }],
    features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } },
    started_at: '2026-11-12T10:15:30.123456+00:00', source: 'logger', model: 'resume test model',
  });
  await startEpisode(database.db, principal, start);
  const files = [file('frames.parquet'), file('videos/side.mp4'), file('videos/top.mp4')];
  const ask = () => requestUploads(database.db, principal, vercelBlobStore(), id, uploadsRequest.parse({ files }));
  return { id, files, ask };
}

describe('uploads asked again after an uploader was killed, on the Vercel Blob driver', () => {
  test('the files that arrived are stored, and the one that did not gets a fresh PUT URL', async () => {
    const { files, ask } = await started();
    const first = (await ask()).files;
    expect(first.map((f) => [f.name, 'url' in f ? f.method : 'stored'])).toEqual([['frames.parquet', 'PUT'], ['videos/side.mp4', 'PUT'], ['videos/top.mp4', 'PUT']]);
    // Killed after frames.parquet and side.mp4 had arrived.
    for (const [i, grant] of first.slice(0, 2).entries()) if ('url' in grant) putTo(grant.url, files[i].size);

    const again = (await ask()).files;
    expect(again.slice(0, 2)).toEqual([{ name: 'frames.parquet', stored: true }, { name: 'videos/side.mp4', stored: true }]);
    expect(again[2]).toMatchObject({ name: 'videos/top.mp4', method: 'PUT', headers: { 'content-type': 'video/mp4' } });
    const top = again[2] as { url: string };
    expect(new URL(top.url).origin + new URL(top.url).pathname).toBe('https://vercel.com/api/blob/');
    expect(new URL(top.url).searchParams.get('pathname')).toMatch(new RegExp(`^episodes/[0-9a-f-]{36}/${files[2].sha256}/videos/top\\.mp4$`));

    putTo(top.url, files[2].size);
    expect((await ask()).files).toEqual(files.map((f) => ({ name: f.name, stored: true })));
  });

  test('an object of another size than declared is not taken as stored: its file gets a PUT URL again', async () => {
    const { files, ask } = await started();
    const first = (await ask()).files;
    if ('url' in first[0]) putTo(first[0].url, files[0].size - 1);
    const again = (await ask()).files;
    expect(again.map((f) => [f.name, 'url' in f ? f.method : 'stored'])).toEqual([['frames.parquet', 'PUT'], ['videos/side.mp4', 'PUT'], ['videos/top.mp4', 'PUT']]);
  });

  test('ending an episode with a file that never arrived is refused with the reason, not answered with a store error', async () => {
    const { id, files, ask } = await started();
    const first = (await ask()).files;
    for (const [i, grant] of first.slice(0, 2).entries()) if ('url' in grant) putTo(grant.url, files[i].size);
    const end = endEpisodeRequest.parse({
      outcome: 'success',
      manifest: {
        frames: 300, fps_measured: { mean: 30, min: 29.5, max: 30.4 }, duration_s: 10,
        features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', 'observation.images.top', 'observation.images.side'],
        cameras: ['side', 'top'].map((name) => ({ name, frames: 300, width: 640, height: 480, codec: 'h264' })),
        drivers: [['policy', 0, 300]], has_policy_action: true, task: TASK,
        files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
      },
    });
    const refusal = await endEpisode(database.db, principal, vercelBlobStore(), id, end).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Refused);
    expect((refusal as Refused).reasons.join(' ')).toContain('videos/top.mp4');
    expect(vi.mocked(sdk.head)).toHaveBeenCalled();
  });
});
