import type { Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface SentFile {
  name: string;
  bytes: Buffer;
  content_type: string;
}

const here = (...parts: string[]) => path.resolve(__dirname, ...parts);
/** The H.264 clips the app ships: 685 frames at 30 fps each. */
export const clip = (name: 'run1_top.mp4' | 'run1_wrist.mp4') => readFileSync(here('../../public/img', name));
/** 684 frames of 6 joints written with the logger's column types (fixtures/make-frames-parquet.py); a human takes over at frame 400. */
export const framesParquet = () => readFileSync(here('fixtures/frames.parquet'));
export const FIXTURE_FRAMES = 684;
export const FIXTURE_TAKEOVER = 400;

export const realFiles = (): SentFile[] => [
  { name: 'frames.parquet', bytes: framesParquet(), content_type: 'application/vnd.apache.parquet' },
  { name: 'videos/top.mp4', bytes: clip('run1_top.mp4'), content_type: 'video/mp4' },
  { name: 'videos/wrist.mp4', bytes: clip('run1_wrist.mp4'), content_type: 'video/mp4' },
];

/**
 * Sends one finished episode through the ingest API the way the logger does: an API key, signed uploads, then the end call.
 * Returns the row id of the run it became.
 */
export async function sendEpisode(page: Page, baseURL: string, files: SentFile[], frames = FIXTURE_FRAMES, joints?: string[]): Promise<{ runId: string; index: number }> {
  const made = await page.request.post('/api/account/api-key', { data: { id: randomUUID() } });
  const { key } = (await made.json()) as { key: string };
  const call = async (pathname: string, body: unknown) => {
    const response = await fetch(baseURL + pathname, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status >= 400) throw new Error(`${pathname} answered ${response.status}: ${await response.text()}`);
    return response.json();
  };
  const id = randomUUID();
  const cameras = files.flatMap((f) => /^videos\/(.+)\.mp4$/.exec(f.name)?.[1] ?? []);
  const described = files.map((f) => ({ name: f.name, size: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'), content_type: f.content_type }));
  await call('/api/v1/episodes', {
    id, station: 'so101-01', fps: 30, source: 'logger', model: 'pi0.5 LoRA v2', started_at: '2026-10-26T09:10:00+00:00',
    cameras: cameras.map((name) => ({ name, width: 640, height: 360 })),
    features: { 'observation.state': { dtype: 'float32', shape: [6], ...(joints ? { names: joints } : {}) }, action: { dtype: 'float32', shape: [6] } },
  });
  const grants = (await call(`/api/v1/episodes/${id}/uploads`, { files: described })).files as { url: string; headers: Record<string, string> }[];
  for (const [i, grant] of grants.entries()) {
    const put = await fetch(grant.url, { method: 'PUT', headers: grant.headers, body: new Uint8Array(files[i].bytes) });
    if (put.status !== 200) throw new Error(`upload of ${files[i].name} answered ${put.status}`);
  }
  const ended = await call(`/api/v1/episodes/${id}/end`, {
    outcome: 'failure',
    manifest: {
      frames, fps_measured: { mean: 30, min: 29.8, max: 30.1 }, duration_s: frames / 30,
      features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', ...cameras.map((c) => `observation.images.${c}`)],
      cameras: cameras.map((name) => ({ name, frames, width: 640, height: 360, codec: 'h264' })),
      drivers: [['policy', 0, FIXTURE_TAKEOVER], ['human', FIXTURE_TAKEOVER, frames - FIXTURE_TAKEOVER]], has_policy_action: true, task: 'Pick up the tube by the cap and lift it',
      files: described.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
    },
  });
  return { runId: ended.run.id, index: ended.run.index };
}
