'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiRunner, ApiTrainJob, ApiTrainJobDetail, Bootstrap } from '@/lib/contract';
import { isActive, isQueueJob, localToday } from '@/lib/domain';
import { useDispatch } from '@/lib/store';

/** How often the queue is read while a job is on its way. Reading it is also what notices a runner that stopped reporting. */
export const QUEUE_POLL_MS = 3000;

export interface TrainQueue {
  /** Jobs that went through the queue, newest first. */
  jobs: ApiTrainJob[];
  /** The log tail, loss curve and events of each job in `jobs` that was asked for. */
  details: Record<string, ApiTrainJobDetail>;
  runners: ApiRunner[];
  /** When the queue was last read, on the server's clock. Null before the first answer. */
  readAt: number | null;
  refresh: () => void;
  cancel: (jobId: string) => void;
  requeue: (jobId: string) => void;
}

const getJson = async <T,>(path: string): Promise<T | null> => {
  try {
    const response = await fetch(path);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
};

/**
 * The training queue as the server holds it, read when `active` turns on, whenever `bump` changes, and every three seconds while
 * a job is queued, preparing or training. A job that fails, is cancelled or is queued again changes which models and Not run yet
 * packs exist, so the store's lists are read again then.
 */
export function useTrainQueue(active: boolean, bump: unknown): TrainQueue {
  const dispatch = useDispatch();
  const [queue, setQueue] = useState<Pick<TrainQueue, 'jobs' | 'details' | 'runners' | 'readAt'>>({ jobs: [], details: {}, runners: [], readAt: null });
  const reading = useRef(false);
  const again = useRef(false);
  const states = useRef<Map<string, string> | null>(null);

  const read = useCallback(async () => {
    if (reading.current) {
      again.current = true;
      return;
    }
    reading.current = true;
    try {
      const [list, runners] = await Promise.all([getJson<{ jobs: ApiTrainJob[] }>('/api/train/jobs'), getJson<{ runners: ApiRunner[]; now: string }>('/api/train/runners')]);
      if (!list || !runners) return;
      const jobs = list.jobs.filter(isQueueJob).reverse();
      const found = await Promise.all(jobs.slice(0, 8).map((job) => getJson<ApiTrainJobDetail>(`/api/train/jobs/${job.id}`)));
      const details = Object.fromEntries(found.filter((d): d is ApiTrainJobDetail => d !== null).map((d) => [d.job.id, d]));
      const before = states.current;
      const now = new Map(jobs.map((job) => [job.id, job.state]));
      states.current = now;
      const hides = (state: string | undefined) => state === 'failed';
      if (before && jobs.some((job) => before.has(job.id) && hides(before.get(job.id)) !== hides(job.state))) {
        const fresh = await getJson<Bootstrap>(`/api/bootstrap?today=${localToday()}`);
        if (fresh) dispatch({ type: 'server/catalog', models: fresh.state.train.models, runModels: fresh.state.run.models, packs: fresh.state.packs });
      }
      setQueue({ jobs, details, runners: runners.runners, readAt: Date.parse(runners.now) });
    } finally {
      reading.current = false;
      if (again.current) {
        again.current = false;
        void read();
      }
    }
  }, [dispatch]);

  useEffect(() => {
    if (active) void read();
  }, [active, bump, read]);

  const polling = active && queue.jobs.some(isActive);
  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => void read(), QUEUE_POLL_MS);
    return () => clearInterval(id);
  }, [polling, read]);

  const act = useCallback(
    async (jobId: string, what: 'cancel' | 'requeue') => {
      await fetch(`/api/train/jobs/${jobId}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID() }) }).catch(() => null);
      void read();
    },
    [read],
  );

  return {
    ...queue,
    refresh: useCallback(() => void read(), [read]),
    cancel: useCallback((jobId: string) => void act(jobId, 'cancel'), [act]),
    requeue: useCallback((jobId: string) => void act(jobId, 'requeue'), [act]),
  };
}
