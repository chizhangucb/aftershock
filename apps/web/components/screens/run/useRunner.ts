'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { growSegs, isDriving, type DriveCommand, type DriveSeg, type EpisodeOutcome, type RunnerStatus } from '@/lib/domain';
import { useAppState } from '@/lib/store';
import { heldLink, readStatus, saveLink, sendCommand, setJumpThreshold, subscribeLink, type RunnerAnswer, type RunnerLink } from '@/lib/runner-link';

/** How often the runner is asked while an episode is open, so the sync countdown and the clock move, and while it is not. */
export const DRIVE_POLL_MS = 200;
export const IDLE_POLL_MS = 1000;
/** How many status polls in a row may go unanswered before the screen stops showing the runner's run: one lost answer is a blip, not a lost runner. */
export const LOST_AFTER = 5;

export interface Runner {
  /** The address and token this browser holds, connected or not. */
  link: RunnerLink | null;
  /** What the runner last said. Null while no runner answers. */
  status: RunnerStatus | null;
  /** The last sentence the runner refused a call with, or why it cannot be reached. */
  error: string | null;
  /** A runner that was answering has stopped: the screen no longer knows what it is doing. */
  lost: boolean;
  segs: DriveSeg[];
  /** Stop was pressed: the run waits for its outcome. */
  marking: boolean;
  /** The outcome the last run was saved with, until the next run starts. */
  saved: EpisodeOutcome | null;
  /** Links this browser to the runner at an address, for the station of this page. A runner of another station is refused. */
  connect: (to: Pick<RunnerLink, 'address' | 'token'>) => Promise<boolean>;
  disconnect: () => void;
  send: (command: DriveCommand, body?: object) => Promise<boolean>;
  stop: () => void;
  mark: (outcome: EpisodeOutcome) => Promise<boolean>;
  setThreshold: (degrees: number) => Promise<boolean>;
}

/**
 * The runner this browser is linked to. `active` is true on the Run screen in Drive mode; nothing is asked of a runner otherwise.
 * The link is the one this browser stored for the station of this page, so a reload keeps the connection, and a page of another
 * station never uses it.
 */
export function useRunner(active: boolean): Runner {
  const station = useAppState((s) => s.station.name);
  const held = useCallback(() => heldLink(station), [station]);
  const link = useSyncExternalStore(subscribeLink, held, () => null);
  const [status, setStatus] = useState<RunnerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [segs, setSegs] = useState<DriveSeg[]>([]);
  const [marking, setMarking] = useState(false);
  const [saved, setSaved] = useState<EpisodeOutcome | null>(null);
  const [lost, setLost] = useState(false);
  const misses = useRef(0);
  const answered = useRef(false);

  const take = useCallback((answer: RunnerAnswer, quiet = false) => {
    const next = answer.status;
    if (next) {
      misses.current = 0;
      answered.current = true;
      setLost(false);
      setStatus(next);
      const episode = next.episode;
      if (episode && isDriving(next.state)) setSegs((before) => growSegs(before, episode.t_frames, episode.driver));
    } else if (!answer.ok) {
      // A poll that got no answer keeps what the runner last said until several in a row are lost.
      if (quiet && ++misses.current < LOST_AFTER) return false;
      if (quiet && answered.current) setLost(true);
      setStatus(null);
    }
    if (answer.ok) setError(null);
    else if (!quiet || !answer.status) setError(answer.reason);
    return answer.ok;
  }, []);

  const driving = status !== null && isDriving(status.state);
  useEffect(() => {
    if (!active || !link) return;
    let current = true;
    const poll = async () => {
      const answer = await readStatus(link);
      if (current && held() === link) take(answer, true);
    };
    void poll();
    const id = setInterval(poll, driving ? DRIVE_POLL_MS : IDLE_POLL_MS);
    return () => {
      current = false;
      clearInterval(id);
    };
  }, [active, link, driving, take, held]);

  const connect = useCallback(
    async (to: Pick<RunnerLink, 'address' | 'token'>) => {
      const next = { address: to.address, token: to.token, station };
      // readStatus refuses a runner that says it drives another station, so only this station's runner is kept.
      const answer = await readStatus(next);
      if (!answer.ok) {
        setError(answer.reason);
        return false;
      }
      saveLink(next);
      return take(answer);
    },
    [take, station],
  );

  const disconnect = useCallback(() => {
    saveLink(null);
    setStatus(null);
    setError(null);
    setSegs([]);
    setMarking(false);
    setSaved(null);
    setLost(false);
    misses.current = 0;
    answered.current = false;
  }, []);

  const send = useCallback(
    async (command: DriveCommand, body: object = {}) => {
      const to = held();
      if (!to) return false;
      if (command === 'run') {
        setSegs([]);
        setSaved(null);
        setMarking(false);
      }
      return take(await sendCommand(to, command, body));
    },
    [take, held],
  );

  const stop = useCallback(() => {
    setMarking(true);
    // The policy stops moving the arm while the person decides how the run went. A person who is driving keeps the arm.
    if (status?.state === 'running') void send('pause');
  }, [status?.state, send]);

  const mark = useCallback(
    async (outcome: EpisodeOutcome) => {
      const ok = await send('end', { outcome });
      if (ok) {
        setMarking(false);
        setSaved(outcome);
      }
      return ok;
    },
    [send],
  );

  const setThreshold = useCallback(
    async (degrees: number) => {
      const to = held();
      return to ? take(await setJumpThreshold(to, degrees)) : false;
    },
    [take, held],
  );

  return { link, status, error, lost, segs, marking, saved, connect, disconnect, send, stop, mark, setThreshold };
}
