// B5. The browser's own line to a runner on the user's machine. The address and the session token live in this browser's
// localStorage and go to the runner only: no request to AfterShock carries them and nothing here writes them to the console.
import type { DriveCommand, RunnerStatus } from './domain';

export interface RunnerLink {
  address: string;
  token: string;
  /**
   * The station the link was made on, which is the station the runner said it drives. A link is used on that station's
   * pages only, and every command names the station, so a runner of another station refuses it.
   */
  station: string;
}

const STORAGE_KEY = 'aftershock.runner';
/** The header that names the station of the page on every call to the runner, as the runner protocol asks. */
export const STATION_HEADER = 'X-AfterShock-Station';

/** A stored link without a station (one kept before links were bound) is no link: it is refused until it is made again. */
const parse = (raw: string | null): RunnerLink | null => {
  try {
    const stored = JSON.parse(raw ?? 'null') as Partial<RunnerLink> | null;
    return stored && typeof stored.address === 'string' && typeof stored.token === 'string' && typeof stored.station === 'string' && stored.station
      ? { address: stored.address, token: stored.token, station: stored.station }
      : null;
  } catch {
    return null;
  }
};

let held: { raw: string | null; station: string; link: RunnerLink | null } = { raw: null, station: '', link: null };
const listeners = new Set<() => void>();

/**
 * The link this browser holds for `station`, or null when it holds none or holds one made on another station. The same
 * object comes back until the stored text or the station changes, as useSyncExternalStore needs.
 */
export function heldLink(station: string): RunnerLink | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {}
  if (raw !== held.raw || station !== held.station) {
    const stored = parse(raw);
    held = { raw, station, link: stored && station && stored.station === station ? stored : null };
  }
  return held.link;
}

export function subscribeLink(changed: () => void) {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}

export function saveLink(link: RunnerLink | null) {
  try {
    if (link?.station) localStorage.setItem(STORAGE_KEY, JSON.stringify({ address: link.address, token: link.token, station: link.station }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
  listeners.forEach((changed) => changed());
}

/** "127.0.0.1:8642" and "http://127.0.0.1:8642/" are the same runner. */
export const cleanAddress = (typed: string) => {
  const trimmed = typed.trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
};

export type RunnerAnswer = { ok: true; status: RunnerStatus } | { ok: false; reason: string; status?: RunnerStatus };

const UNREACHABLE = 'The runner did not answer at that address. Check that aftershock-runner drive is running on this machine and that it was started with --origin set to this page.';

async function ask(link: RunnerLink, method: 'GET' | 'POST', path: string, body?: object): Promise<RunnerAnswer> {
  let response: Response;
  try {
    response = await fetch(link.address + path, {
      method,
      headers: { authorization: `Bearer ${link.token}`, [STATION_HEADER]: link.station, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    return { ok: false, reason: UNREACHABLE };
  }
  const answer = (await response.json().catch(() => null)) as (RunnerStatus & { reason?: string; status?: RunnerStatus }) | null;
  const status = response.ok ? answer : answer?.status;
  // A runner that drives another station is not this station's runner: nothing it says is shown here as this arm's.
  if (status && status.station !== link.station) return { ok: false, reason: otherStation(status.station, link.station) };
  if (response.ok && answer) return { ok: true, status: answer };
  return { ok: false, reason: answer?.reason ?? `The runner answered ${response.status}.`, ...(answer?.status ? { status: answer.status } : {}) };
}

export const otherStation = (runs: string | undefined, page: string) =>
  runs
    ? `This runner drives ${runs}, and this page works on ${page}. Start the runner of ${page} with --station ${page}, or switch to ${runs} in the station list.`
    : `This runner does not say which station it drives. Update aftershock-runner and start it with --station ${page}.`;

export const readStatus = (link: RunnerLink) => ask(link, 'GET', '/status');
export const sendCommand = (link: RunnerLink, command: DriveCommand, body: object = {}) => ask(link, 'POST', `/${command}`, body);
export const setJumpThreshold = (link: RunnerLink, degrees: number) => ask(link, 'POST', '/settings', { jump_threshold_deg: degrees });

/** An <img> cannot send a header, so the stream takes the token in its query, as the runner documents. */
export const streamUrl = (link: RunnerLink, camera: string) => `${link.address}/stream/${encodeURIComponent(camera)}.mjpg?token=${encodeURIComponent(link.token)}`;
