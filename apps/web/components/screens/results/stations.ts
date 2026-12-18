'use client';

import { useEffect, useState } from 'react';
import type { ApiStationResults } from '@/lib/contract';

export interface StationRows {
  /** Null until the server has answered. */
  rows: ApiStationResults[] | null;
  /** The last read got no answer. */
  failed: boolean;
}

/** B12. The outcome counts of every station of the company, read each time the Stations tab opens or the runs here change. */
export function useStationResults(active: boolean, revision: unknown): StationRows {
  const [found, setFound] = useState<StationRows>({ rows: null, failed: false });
  useEffect(() => {
    if (!active) return;
    let current = true;
    fetch('/api/results/stations')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((answer: { rows: ApiStationResults[] }) => current && setFound({ rows: answer.rows, failed: false }))
      .catch(() => current && setFound((before) => ({ rows: before.rows, failed: true })));
    return () => {
      current = false;
    };
  }, [active, revision]);
  return found;
}
