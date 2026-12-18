import type { SegmentKind } from '../../contract';
import type { DataOptions } from './contract';

interface DriveSpan {
  kind: SegmentKind;
  start: number;
  end: number;
}

/**
 * How many frames of a run the data options leave for training. It follows `plan_frames` of the logger's export code, which is
 * what the runner builds the dataset with: the ranges in `drop` go, recovery goes when it is left out, and so do the policy-driven
 * frames in the trim window before each takeover. A run with no policy segment is a demonstration and keeps every frame.
 */
export function keptFrames(drive: readonly DriveSpan[], frames: number, fps: number, options: Pick<DataOptions, 'trim_before_takeover_s' | 'include_recovery'>, drop: readonly { start: number; end: number }[] = []): number {
  const keep = new Array<boolean>(frames).fill(true);
  const clear = (start: number, end: number) => {
    for (let i = Math.max(0, start); i < Math.min(end, frames); i++) keep[i] = false;
  };
  for (const span of drop) clear(span.start, span.end);
  if (drive.some((d) => d.kind === 'policy')) {
    const human = new Array<boolean>(frames).fill(false);
    for (const d of drive) if (d.kind !== 'policy') for (let i = Math.max(0, d.start); i < Math.min(d.end, frames); i++) human[i] = true;
    for (const d of drive) if (d.kind === 'recovery' && !options.include_recovery) clear(d.start, d.end);
    const window = Math.round(options.trim_before_takeover_s * fps);
    for (const d of drive) {
      if (d.kind === 'policy') continue;
      for (let i = Math.max(0, d.start - window); i < Math.min(d.start, frames); i++) if (!human[i]) keep[i] = false;
    }
  }
  return keep.filter(Boolean).length;
}
