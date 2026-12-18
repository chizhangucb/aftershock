'use client';

import { useEffect, useRef } from 'react';
import { PAGE_STATION_HEADER, type ArmState } from '@/lib/contract';
import { ARM_REPORT_MS } from '@/lib/domain';

/**
 * B12. Tells AfterShock what the arm of this station is doing, so the station list of every browser of the company can say it.
 * The report is repeated while a run is on, and the server reads the arm as idle once the reports stop. An arm this page never
 * saw busy is not reported idle: another browser may be the one that drives it. Each report names the station of this page, so a
 * page left open after the browser switched to another station reports nothing.
 */
export function useArmReport(station: string, arm: ArmState) {
  const busy = useRef(false);
  useEffect(() => {
    if (arm === 'idle' && !busy.current) return;
    busy.current = arm !== 'idle';
    const report = () =>
      void fetch('/api/stations/arm', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PAGE_STATION_HEADER]: station },
        body: JSON.stringify({ state: arm }),
        keepalive: true,
      }).catch(() => {});
    report();
    if (arm === 'idle') return;
    const id = setInterval(report, ARM_REPORT_MS);
    return () => clearInterval(id);
  }, [station, arm]);
}
