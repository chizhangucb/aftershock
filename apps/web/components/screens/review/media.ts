'use client';

import { useEffect, useState } from 'react';
import type { Run } from '@/lib/domain';
import { FRAMES_FILE, pickCameras, videoFile } from '@/lib/ingest';
import type { V1File } from '@/lib/server/ingest/contract';

/** A stored file the browser can read ranges of. */
export interface StoredFile {
  url: string;
  size: number;
}

export interface RunMedia {
  /** The camera names behind `top` and `pip`. */
  cameras: { top: string; pip: string | null };
  /** Undefined until the signed URL has arrived. */
  top: string | undefined;
  /** Null when the run has one camera, so the corner view has nothing to show. */
  pip: string | undefined | null;
  /** The per-frame table. Undefined until the file list has arrived, null when the run has none stored. */
  frames: StoredFile | undefined | null;
  /** What the dataset calls each joint, in order; missing when it does not say. */
  joints?: string[];
}

/**
 * The signed URLs of a run that has stored files, or null for a run without any, which plays the demo clip.
 * The URLs are asked for when the run opens; they outlive any one viewing by far.
 */
export function useRunMedia(run: Pick<Run, 'id' | 'cams'>): RunMedia | null {
  const [loaded, setLoaded] = useState<{ id: string; files: Map<string, StoredFile>; joints?: string[] } | null>(null);
  const id = run.cams?.length ? run.id : undefined;
  useEffect(() => {
    if (!id) return;
    let current = true;
    fetch(`/api/runs/${id}/files`)
      .then((response) => (response.ok ? (response.json() as Promise<{ files: V1File[]; joints?: string[] }>) : { files: [] as V1File[], joints: undefined }))
      .then(({ files, joints }) => current && setLoaded({ id, files: new Map(files.map((f) => [f.name, { url: f.url, size: f.size }])), joints }))
      .catch(() => {});
    return () => {
      current = false;
      // The list goes with the run. Kept, it would be shown the moment the run is opened again and then replaced by the
      // freshly signed one, and a video whose address changes starts loading from nothing.
      setLoaded(null);
    };
  }, [id]);
  if (!id || !run.cams) return null;
  const { top, pip } = pickCameras(run.cams);
  const files = loaded?.id === id ? loaded.files : undefined;
  return {
    joints: loaded?.id === id ? loaded.joints : undefined,
    cameras: { top, pip },
    top: files?.get(videoFile(top))?.url,
    pip: pip === null ? null : files?.get(videoFile(pip))?.url,
    frames: files && (files.get(FRAMES_FILE) ?? null),
  };
}
