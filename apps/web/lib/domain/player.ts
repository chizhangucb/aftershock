import { FPS } from './types';

export const RATES = [0.5, 1, 2] as const;
export type Rate = (typeof RATES)[number];

/**
 * What the Review player is doing. There is no other playback flag anywhere: the video elements are driven from this.
 * paused: both cameras hold `frame`.
 * playing: both cameras run at `rate`; `frame` follows the frames the top camera presents.
 * seeking: both cameras are moving to `frame`; `resume` says whether they play on once both are there.
 */
export type Playback = { phase: 'paused' } | { phase: 'playing' } | { phase: 'seeking'; resume: boolean };

export interface Player {
  /** The stage this player belongs to. A player of another stage is stale. */
  key: string;
  /** Length of the run in frames. `frame` runs from 0 to `frames - 1`. */
  frames: number;
  frame: number;
  rate: Rate;
  playback: Playback;
}

export type PlayerEvent =
  | { type: 'toggle' }
  | { type: 'pause' }
  | { type: 'slower' }
  | { type: 'faster' }
  | { type: 'nextRate' }
  /** Go to a frame and carry on as before: playing stays playing. */
  | { type: 'seek'; frame: number }
  /** Go some frames forward or back and hold there. */
  | { type: 'step'; frames: number }
  /** Both cameras have arrived at the frame asked for. */
  | { type: 'seeked' }
  /** The top camera presented this frame while playing. */
  | { type: 'frame'; frame: number }
  | { type: 'ended' };

export const newPlayer = (key: string, frames: number): Player => ({ key, frames, frame: 0, rate: 1, playback: { phase: 'paused' } });

const clamp = (p: Player, frame: number) => Math.min(Math.max(0, p.frames - 1), Math.max(0, Math.round(frame)));
const goes = (p: Player) => p.playback.phase === 'playing' || (p.playback.phase === 'seeking' && p.playback.resume);
const seek = (p: Player, frame: number, resume: boolean): Player => ({ ...p, frame: clamp(p, frame), playback: { phase: 'seeking', resume } });
/** Starting from the last frame starts over, as a video element does. */
const play = (p: Player): Player => (p.frame >= p.frames - 1 ? seek(p, 0, true) : p.playback.phase === 'seeking' ? seek(p, p.frame, true) : { ...p, playback: { phase: 'playing' } });
/** Pausing settles both cameras on the frame last shown, so they hold the same frame and not two neighbours. */
const pause = (p: Player): Player => (p.playback.phase === 'paused' ? p : seek(p, p.frame, false));
const rated = (p: Player, by: number): Player => play({ ...p, rate: RATES[Math.min(RATES.length - 1, Math.max(0, RATES.indexOf(p.rate) + by))] });

export function playerReducer(p: Player, event: PlayerEvent): Player {
  switch (event.type) {
    case 'toggle':
      return goes(p) ? pause(p) : play(p);
    case 'pause':
      return pause(p);
    case 'slower':
      return rated(p, -1);
    case 'faster':
      return rated(p, 1);
    case 'nextRate':
      return { ...p, rate: RATES[(RATES.indexOf(p.rate) + 1) % RATES.length] };
    case 'seek':
      return seek(p, event.frame, goes(p));
    case 'step':
      return seek(p, p.frame + event.frames, false);
    case 'seeked':
      return p.playback.phase === 'seeking' ? { ...p, playback: { phase: p.playback.resume ? 'playing' : 'paused' } } : p;
    case 'frame':
      return p.playback.phase === 'playing' && clamp(p, event.frame) !== p.frame ? { ...p, frame: clamp(p, event.frame) } : p;
    case 'ended':
      return p.playback.phase === 'playing' ? { ...p, frame: Math.max(0, p.frames - 1), playback: { phase: 'paused' } } : p;
  }
}

/**
 * Where a frame sits in a clip of `duration` seconds that shows the whole run: the middle of the frame, so a seek never lands on the edge
 * between two. A stored camera file has one video frame per run frame; the demo clip is stretched over runs of other lengths.
 */
export const timeOfFrame = (frame: number, frames: number, duration: number) => ((frame + 0.5) * (duration || frames / FPS)) / frames;

/** The run frame a clip shows at `mediaTime`, the presentation time of a video frame. */
export const frameAtTime = (mediaTime: number, frames: number, duration: number) =>
  Math.min(Math.max(0, frames - 1), Math.max(0, Math.floor((mediaTime * frames) / (duration || frames / FPS) + 1e-3)));

/** Every frame where a drive or subtask segment starts or ends, in order. */
export function boundaries(spans: readonly (readonly [string, number, number])[]): number[] {
  return [...new Set(spans.flatMap((s) => [s[1], s[2]]))].sort((a, b) => a - b);
}

/** The nearest boundary before or after `frame`, or `frame` itself when there is none that way. */
export function boundaryFrom(sorted: readonly number[], frame: number, direction: -1 | 1): number {
  const next = direction === 1 ? sorted.find((b) => b > frame) : sorted.findLast((b) => b < frame);
  return next ?? frame;
}
