'use client';

import { useEffect, useReducer, type RefObject } from 'react';
import { frameAtTime, newPlayer, playerReducer, timeOfFrame, type Player, type PlayerEvent } from '@/lib/domain';

type Video = RefObject<HTMLVideoElement | null>;

/** A corner camera this far off the top camera is put back with a seek; anything less is closed by playing it a little faster or slower. */
const RESYNC_S = 0.1;
/** How hard the corner camera's speed leans against its lag: one frame behind plays it a tenth faster, so the gap closes in a third of a second. */
const PULL_PER_SECOND = 3;
const MAX_PULL = 0.25;

/** A stale player belongs to a stage that has started over since; the stage shows a fresh one in its place. */
const reduce = (p: Player, event: PlayerEvent | { type: 'reset'; key: string; frames: number }) => (event.type === 'reset' ? newPlayer(event.key, event.frames) : playerReducer(p, event));

/**
 * The Review player: one state machine (lib/domain/player.ts) and the two video elements made to follow it.
 * Nothing else plays, pauses or seeks the videos. The top camera is the clock; the corner camera is held to it.
 */
export function usePlayer(top: Video, corner: Video, stageKey: string, frames: number) {
  const [held, send] = useReducer(reduce, undefined, () => newPlayer(stageKey, frames));
  const player = held.key === stageKey ? held : newPlayer(stageKey, frames);

  useEffect(() => {
    send({ type: 'reset', key: stageKey, frames });
  }, [stageKey, frames]);

  const { phase } = player.playback;
  const target = phase === 'seeking' ? player.frame : -1;
  const { rate } = player;

  useEffect(() => {
    const lead = top.current;
    if (!lead || phase === 'paused') {
      lead?.pause();
      corner.current?.pause();
      return;
    }
    const follower = corner.current && !corner.current.hidden && corner.current.currentSrc ? corner.current : null;
    const videos = follower ? [lead, follower] : [lead];

    if (phase === 'seeking') {
      const stop = new AbortController();
      let waiting = videos.length;
      const arrived = () => --waiting === 0 && send({ type: 'seeked' });
      for (const video of videos) {
        video.pause();
        const go = () => {
          // Each clip is asked for the same run frame; the two files may differ in length by a frame.
          const time = timeOfFrame(target, frames, video.duration);
          if (Math.abs(video.currentTime - time) < 1e-4 && !video.seeking) return arrived();
          video.addEventListener('seeked', arrived, { once: true, signal: stop.signal });
          video.currentTime = time;
        };
        if (video.readyState >= 1) go();
        else video.addEventListener('loadedmetadata', go, { once: true, signal: stop.signal });
      }
      return () => stop.abort();
    }

    const stop = new AbortController();
    let frameCallback = 0;
    const onFrame: VideoFrameRequestCallback = (_now, shown) => {
      send({ type: 'frame', frame: frameAtTime(shown.mediaTime, frames, lead.duration) });
      if (follower) {
        const lag = lead.currentTime - follower.currentTime;
        if (Math.abs(lag) > RESYNC_S) follower.currentTime = lead.currentTime;
        else follower.playbackRate = rate * (1 + Math.max(-MAX_PULL, Math.min(MAX_PULL, lag * PULL_PER_SECOND)));
      }
      frameCallback = lead.requestVideoFrameCallback(onFrame);
    };
    frameCallback = lead.requestVideoFrameCallback(onFrame);
    lead.addEventListener('ended', () => send({ type: 'ended' }), { signal: stop.signal });
    for (const video of videos) {
      video.playbackRate = rate;
      video.play().catch(() => {});
    }
    return () => {
      stop.abort();
      lead.cancelVideoFrameCallback(frameCallback);
    };
    // The refs are stable; `target` restarts the effect for each new seek.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, target, rate, stageKey, frames]);

  return { player, send: send as (event: PlayerEvent) => void };
}
