'use client';

import { useEffect, useState } from 'react';
import { smoothness } from '@aftershock/stats';
import { FPS, type Run, type SmoothRun } from '@/lib/domain';
import { FRAMES_FILE } from '@/lib/ingest';
import type { V1File } from '@/lib/server/ingest/contract';
import { loadFrames } from '../review/frames';

const WHY: Record<string, string> = {
  too_short: 'the run has fewer than four frames',
  no_movement: 'the arm did not move',
  no_variation: 'the motion has no jerk at all',
  no_runs: 'the frames hold no joints',
  out_of_range: 'the frames hold a value that is not a number',
};

async function measure(run: Run): Promise<SmoothRun> {
  try {
    const response = await fetch(`/api/runs/${run.id}/files`);
    const { files } = response.ok ? ((await response.json()) as { files: V1File[] }) : { files: [] };
    const frames = files.find((f) => f.name === FRAMES_FILE);
    if (!frames) return { e: run.e, ldlj: null, why: 'no stored joint positions' };
    const series = await loadFrames({ url: frames.url, size: frames.size });
    const positions = Array.from({ length: series.frames }, (_, frame) => series.state.map((joint) => joint[frame]));
    const result = smoothness({ positions, fps: FPS });
    return result.ok ? { e: run.e, ldlj: result.value.ldlj } : { e: run.e, ldlj: null, why: WHY[result.reason] ?? result.detail };
  } catch {
    return { e: run.e, ldlj: null, why: 'the stored frames could not be read' };
  }
}

/**
 * B6. The smoothness of every run of a model run that has stored files, measured here from its joint positions with the
 * library's log dimensionless jerk. Nothing is read until `active` is true. Null while the runs are being read.
 */
export function useSmoothness(active: boolean, packId: string | undefined, runs: readonly Run[]): SmoothRun[] | null {
  const [done, setDone] = useState<{ key: string; runs: SmoothRun[] } | null>(null);
  const stored = runs.filter((r) => r.id && r.cams?.length);
  const key = `${packId}:${stored.map((r) => r.id).join(',')}`;
  useEffect(() => {
    if (!active || !stored.length) return;
    let current = true;
    void (async () => {
      const out: SmoothRun[] = [];
      // Three at a time: each run is one or two range requests.
      for (let i = 0; i < stored.length; i += 3) out.push(...(await Promise.all(stored.slice(i, i + 3).map(measure))));
      if (current) setDone({ key, runs: out });
    })();
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the stored runs
  }, [active, key]);
  if (!stored.length) return active ? [] : null;
  return done?.key === key ? done.runs : null;
}
