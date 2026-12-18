'use client';

import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { ApiStation } from '@/lib/contract';
import { STATION_NAME, STATION_NAME_RULE, canTakeOver, stationDoing } from '@/lib/domain';

/** The list is read again this often while the menu is open, so an arm that starts to need help shows without a reload. */
const REFRESH_MS = 3000;
const runsText = (n: number) => (n === 1 ? '1 run' : `${n} runs`);

async function post(path: string, body: unknown): Promise<{ ok: boolean; reason: string }> {
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (response.ok) return { ok: true, reason: '' };
    const answer = (await response.json().catch(() => null)) as { reason?: string; issues?: { message: string }[] } | null;
    return { ok: false, reason: answer?.issues?.[0]?.message ?? answer?.reason ?? `The server answered ${response.status}.` };
  } catch {
    return { ok: false, reason: 'The server did not answer. Check the connection and try again.' };
  }
}

const SWITCHED_KEY = 'aftershock.station-switched';

/** The station is one cookie shared by every tab, so a switch reloads the other tabs. The runner link stays: it is bound to its own station. */
function leaveStation() {
  try {
    localStorage.setItem(SWITCHED_KEY, String(Date.now()));
  } catch {}
}

/** The stations of the company inside the wordmark menu (SPEC B12): pick one to work on it, or add one. */
export function StationMenu({ open, children }: { open: boolean; children: ReactNode }) {
  const [stations, setStations] = useState<ApiStation[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== SWITCHED_KEY) return;
      location.reload();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    const load = (first: boolean) =>
      fetch('/api/stations')
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((answer: { stations: ApiStation[] }) => {
          if (stale) return;
          setStations(answer.stations);
          if (first) setError('');
        })
        .catch(() => {
          // A refresh that fails keeps the list that is shown; only the first read has nothing to show.
          if (!stale && first) setError('The station list did not load. Close the menu and open it again.');
        });
    void load(true);
    const id = setInterval(() => void load(false), REFRESH_MS);
    return () => {
      stale = true;
      clearInterval(id);
    };
  }, [open]);

  const go = async (station: string) => {
    setBusy(true);
    const switched = await post('/api/stations/current', { station });
    if (switched.ok) {
      leaveStation();
      history.replaceState(null, '', '#station');
      location.reload();
      return;
    }
    setBusy(false);
    setError(switched.reason);
  };

  const takeOver = async (station: string) => {
    setBusy(true);
    const taken = await post('/api/stations/takeover', { station });
    if (taken.ok) {
      leaveStation();
      history.replaceState(null, '', '#run');
      location.reload();
      return;
    }
    setBusy(false);
    setError(taken.reason);
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!STATION_NAME.test(name.trim())) return setError(STATION_NAME_RULE);
    const id = crypto.randomUUID();
    setBusy(true);
    const made = await post('/api/stations', { id, name: name.trim() });
    if (made.ok) return go(id);
    setBusy(false);
    setError(made.reason);
  };

  return (
    <>
      <div className="mitems" role="menu" aria-label="AfterShock">
        {children}
        <span className="mlabel" role="presentation">
          Stations
        </span>
        <div className="robots stations" role="group" aria-label="Stations" id="stlist">
          {stations?.map((st) => {
            const take = canTakeOver(st.arm);
            return (
              <Fragment key={st.id}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={st.current}
                  className={['chip', st.current ? 'on' : '', take || st.takeoverTarget ? 'act' : ''].filter(Boolean).join(' ')}
                  data-station={st.name}
                  disabled={busy}
                  onClick={() => !st.current && go(st.id)}
                >
                  <span className="mono">{st.name}</span>
                  <small data-state={st.state} data-arm={st.arm} data-driver={st.driver ?? undefined}>{`${stationDoing(st)} · ${runsText(st.runs)}`}</small>
                </button>
                {st.takeoverTarget && (
                  <span className="tag sttarget" data-target={st.name}>
                    Take over target
                  </span>
                )}
                {take && (
                  <button
                    type="button"
                    role="menuitem"
                    className="sttake"
                    data-take={st.name}
                    aria-label={`Take over ${st.name}`}
                    title="Tells the runner of this station to hand its arm to a person, makes the station the Take over target and opens its Run screen"
                    disabled={busy}
                    onClick={(e) => {
                      // The menu stays open: a refusal is said in it, and a takeover that went through loads the page anyway.
                      e.nativeEvent.stopPropagation();
                      void takeOver(st.id);
                    }}
                  >
                    Take over
                  </button>
                )}
              </Fragment>
            );
          })}
        </div>
        {!adding && (
          <button
            type="button"
            id="stadd"
            role="menuitem"
            onClick={(e) => {
              e.nativeEvent.stopPropagation();
              setAdding(true);
            }}
          >
            + New station
          </button>
        )}
      </div>
      {adding && (
        <form id="stnew" onSubmit={add} onClick={(e) => e.nativeEvent.stopPropagation()}>
          <input id="stname" className="mono" aria-label="Station name" autoComplete="off" spellCheck={false} maxLength={40} value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn" id="stsave" disabled={busy || !name.trim()}>
            Add
          </button>
        </form>
      )}
      <p className="sterr" id="sterr" role="alert" hidden={!error}>
        {error}
      </p>
    </>
  );
}
