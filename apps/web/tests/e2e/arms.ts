import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { ArmState } from '../../lib/contract';

/** Adds a station to the company through the data API and answers its id. */
export async function addStationByApi(page: Page, name: string): Promise<string> {
  const id = randomUUID();
  const made = await page.request.post('/api/stations', { data: { id, name } });
  if (made.status() !== 200) throw new Error(`adding station ${name} answered ${made.status()}`);
  return id;
}

/** The ids of the company's stations by name. */
export async function stationIds(page: Page): Promise<Record<string, string>> {
  const { stations } = (await (await page.request.get('/api/stations')).json()) as { stations: { id: string; name: string }[] };
  return Object.fromEntries(stations.map((s) => [s.name, s.id]));
}

/** Reports an arm state as the Run screen of another browser would: the same gate session, a page of the station `stationId`. */
export async function reportArm(page: Page, stationId: string, state: ArmState) {
  const gate = (await page.context().cookies()).filter((c) => c.name !== 'as_station').map((c) => `${c.name}=${c.value}`).join('; ');
  const name = Object.entries(await stationIds(page)).find(([, id]) => id === stationId)?.[0];
  if (!name) throw new Error(`the company has no station ${stationId}`);
  const answer = await page.request.post('/api/stations/arm', { data: { state }, headers: { cookie: `${gate}; as_station=${stationId}`, 'x-aftershock-station': name } });
  if (answer.status() !== 200) throw new Error(`the arm report answered ${answer.status()}`);
}
