'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ApiAbSession } from '@/lib/contract';

export interface AbSessions {
  /** Newest first. Null until the server has answered once. */
  sessions: ApiAbSession[] | null;
  refresh: () => Promise<void>;
  /** Puts a session the server just answered with in the list, in place of its older copy. */
  take: (session: ApiAbSession) => void;
}

/** B14. The station's A/B sessions, read when `active` turns on and whenever `refresh` is called. */
export function useAbSessions(active: boolean): AbSessions {
  const [sessions, setSessions] = useState<ApiAbSession[] | null>(null);
  const read = useCallback(async (): Promise<ApiAbSession[] | null> => {
    try {
      const response = await fetch('/api/ab/sessions');
      return response.ok ? ((await response.json()) as { sessions: ApiAbSession[] }).sessions : null;
    } catch {
      // The server could not be reached; what the page has stays.
      return null;
    }
  }, []);
  const refresh = useCallback(async () => {
    const found = await read();
    if (found) setSessions(found);
  }, [read]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void read().then((found) => current && found && setSessions(found));
    return () => {
      current = false;
    };
  }, [active, read]);
  const take = useCallback((session: ApiAbSession) => setSessions((before) => [session, ...(before ?? []).filter((x) => x.id !== session.id)]), []);
  return { sessions, refresh, take };
}
