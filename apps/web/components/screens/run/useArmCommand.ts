'use client';

import { useEffect, useRef, useState } from 'react';
import { PAGE_STATION_HEADER } from '@/lib/contract';
import { ARM_COMMAND_POLL_MS, armStateOf, canTakeOver, parseArmCommand, type DriveState } from '@/lib/domain';

/**
 * B12. Take over pressed in the station list of any browser of the company reaches the runner through the Run screen that
 * holds its link: while a policy holds the arm this screen asks AfterShock for a waiting take-over and sends it to the runner.
 * A command is sent once per id, and a send the runner did not take is tried again at the next read. Answers true while the
 * takeover that is going on came from the list. The page asks for the Take over of its own station only: a page left open after the
 * browser switched to another station is refused, so it never sends that station's Take over to its runner.
 */
export function useArmCommand(station: string, state: DriveState | null, marking: boolean, takeOver: () => Promise<boolean>): boolean {
  const held = canTakeOver(armStateOf(state, marking));
  const acted = useRef<string | null>(null);
  const send = useRef(takeOver);
  const [fromList, setFromList] = useState(false);
  useEffect(() => {
    send.current = takeOver;
  });
  useEffect(() => {
    if (!held) return;
    let current = true;
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      try {
        const answer = await fetch('/api/stations/arm', { cache: 'no-store', headers: { [PAGE_STATION_HEADER]: station } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const command = parseArmCommand(answer);
        if (!current) return;
        if (!command || command.id === acted.current) return setFromList(false);
        if (await send.current()) {
          acted.current = command.id;
          setFromList(true);
        }
      } finally {
        asking = false;
      }
    };
    void ask();
    const id = setInterval(ask, ARM_COMMAND_POLL_MS);
    return () => {
      current = false;
      clearInterval(id);
    };
  }, [held, station]);
  return fromList && (state === 'syncing' || state === 'human');
}
