import { createHash, randomBytes, randomUUID } from 'node:crypto';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface KeyClient {
  /** A request as a logger or a runner makes it: the API key and no gate cookie. Pass `key: null` to send none. */
  (pathname: string, init?: { body?: unknown; key?: string | null }): Promise<{ status: number; body: Json }>;
}

export const keyClient = (base: () => string, key: () => string): KeyClient => async (pathname, init = {}) => {
  const token = init.key === undefined ? key() : init.key;
  const response = await fetch(base() + pathname, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
};

export interface TestFile {
  name: string;
  bytes: Buffer;
  size: number;
  sha256: string;
  content_type: string;
}

const file = (name: string): TestFile => {
  const bytes = randomBytes(2000 + Math.floor(Math.random() * 500));
  return { name, bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), content_type: name.endsWith('.mp4') ? 'video/mp4' : 'application/vnd.apache.parquet' };
};

export interface Ingested {
  episodeId: string;
  runId: string;
  packId: string;
  files: TestFile[];
}

/**
 * Sends one whole episode through the ingest protocol: start, signed uploads of random bytes, end. The server never opens the files.
 * `drivers` is the manifest's run-length list; `manifest` adds or replaces manifest keys.
 */
export async function ingestEpisode(
  v1: KeyClient,
  options: { station?: string; model?: string; frames?: number; drivers?: [string, number, number][]; outcome?: string; manifest?: object; start?: object } = {},
): Promise<Ingested> {
  const frames = options.frames ?? 300;
  const id = randomUUID();
  const start = await v1('/api/v1/episodes', {
    body: {
      id, station: options.station ?? 'so101-01', task: 'Pick up the tube by the cap and lift it', fps: 30,
      cameras: [{ name: 'top', width: 640, height: 480 }, { name: 'wrist', width: 640, height: 480 }],
      features: { 'observation.state': { dtype: 'float32', shape: [6] }, action: { dtype: 'float32', shape: [6] } },
      started_at: '2026-11-12T10:15:30.123456+00:00', source: 'logger', model: options.model ?? 'queue test model', ...options.start,
    },
  });
  if (start.status !== 201) throw new Error(`start answered ${start.status} ${JSON.stringify(start.body)}`);
  const files = ['frames.parquet', 'videos/top.mp4', 'videos/wrist.mp4'].map(file);
  const grants = (await v1(`/api/v1/episodes/${id}/uploads`, { body: { files: files.map(({ name, size, sha256, content_type }) => ({ name, size, sha256, content_type })) } })).body.files;
  for (const [i, grant] of grants.entries()) {
    const put = await fetch(grant.url, { method: grant.method, headers: grant.headers, body: new Uint8Array(files[i].bytes) });
    if (put.status !== 200) throw new Error(`upload answered ${put.status}`);
  }
  const end = await v1(`/api/v1/episodes/${id}/end`, {
    body: {
      outcome: options.outcome ?? 'success',
      manifest: {
        frames, fps_measured: { mean: 30, min: 29.5, max: 30.4 }, duration_s: frames / 30,
        features_present: ['frame_index', 'timestamp', 'observation.state', 'action', 'policy_action', 'intervention', 'driver', 'observation.images.top', 'observation.images.wrist'],
        cameras: ['top', 'wrist'].map((name) => ({ name, frames, width: 640, height: 480, codec: 'h264' })),
        drivers: options.drivers ?? [['policy', 0, frames]], has_policy_action: true, task: 'Pick up the tube by the cap and lift it',
        files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
        ...options.manifest,
      },
    },
  });
  if (end.status !== 200) throw new Error(`end answered ${end.status} ${JSON.stringify(end.body)}`);
  return { episodeId: id, runId: end.body.run.id, packId: end.body.run.pack_id, files };
}
