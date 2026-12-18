import { expect, type Page } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// A program with an API key that talks to /api/v1 with no browser session, as the Python logger does.
// The camera files are the real H.264 clips the app ships.

export const STATION = 'so101-01';
/** How often a page in Watch mode asks for arrivals. */
export const POLL = 2000;
const media = (name: string) => readFileSync(path.resolve(__dirname, '../../public/img', name));

interface Sent {
  name: string;
  bytes: Buffer;
  content_type: string;
}
const FILES = (): Sent[] => [
  // The server never opens the parquet, so any bytes stand for it here.
  { name: 'frames.parquet', bytes: randomBytes(4096), content_type: 'application/vnd.apache.parquet' },
  { name: 'videos/top.mp4', bytes: media('run1_top.mp4'), content_type: 'video/mp4' },
  { name: 'videos/wrist.mp4', bytes: media('run1_wrist.mp4'), content_type: 'video/mp4' },
];
const described = (files: Sent[]) => files.map((f) => ({ name: f.name, size: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'), content_type: f.content_type }));

/** A logger: it holds the API key and talks to /api/v1 with no browser session. */
export async function logger(page: Page, baseURL: string) {
  const made = await page.request.post('/api/account/api-key', { data: { id: randomUUID() } });
  const { key } = (await made.json()) as { key: string };
  const call = async (pathname: string, body: unknown) => {
    const response = await fetch(baseURL + pathname, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return {
    /** Starts an episode on the real session's model and day, uploads its files and ends it. */
    async episode(end: { outcome?: string; drivers?: [string, number, number][]; manifest?: object; start?: object } = {}) {
      const id = randomUUID();
      const files = FILES();
      const start = await call('/api/v1/episodes', {
        id, station: STATION, fps: 30, source: 'logger', model: 'pi0.5 LoRA v2', started_at: '2026-10-26T09:10:00+00:00',
        cameras: [{ name: 'top', width: 640, height: 360 }, { name: 'wrist', width: 640, height: 360 }],
        features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } },
        ...end.start,
      });
      expect(start.status).toBe(201);
      const grants = (await call(`/api/v1/episodes/${id}/uploads`, { files: described(files) })).body.files;
      for (const [i, grant] of grants.entries()) {
        expect((await fetch(grant.url, { method: 'PUT', headers: grant.headers, body: new Uint8Array(files[i].bytes) })).status).toBe(200);
      }
      return call(`/api/v1/episodes/${id}/end`, {
        ...(end.outcome === '' ? {} : { outcome: end.outcome ?? 'success' }),
        manifest: {
          frames: 684, fps_measured: { mean: 30, min: 29.8, max: 30.1 }, duration_s: 22.8,
          features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', 'observation.images.top', 'observation.images.wrist'],
          cameras: [{ name: 'top', frames: 684, width: 640, height: 360, codec: 'h264' }, { name: 'wrist', frames: 684, width: 640, height: 360, codec: 'h264' }],
          drivers: end.drivers ?? [['policy', 0, 684]], has_policy_action: true, task: 'Pick up the tube by the cap and lift it',
          files: described(files).map(({ name, size, sha256 }) => ({ name, size, sha256 })),
          ...end.manifest,
        },
      });
    },
  };
}
