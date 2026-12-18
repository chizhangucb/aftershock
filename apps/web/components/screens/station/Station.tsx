'use client';

import { useEffect, useState } from 'react';
import { LOGGER_SNIPPET, MODE_NOTE, MODE_TIPS, POLICY_HOSTS, ROBOTS, ROBOT_CHIPS } from '@/lib/domain';
import { useAppState, useDispatch, useMode, useRoute } from '@/lib/store';
import { checkLine } from '@/lib/ingest';
import { Tasks } from './Tasks';

// app.css is the prototype's stylesheet line for line and has no red text class; the failing check takes the token directly.
const BAD = { color: 'var(--bad)' };

const Caret = () => (
  <svg className="caret" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
    <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

/** The Drive and Watch Setup menus. Any click on the page closes both; Escape closes only the Drive one, as in the prototype. */
function useSetupMenus() {
  const [setOpen, setSetOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  useEffect(() => {
    const onClick = () => {
      setSetOpen(false);
      setLogOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSetOpen(false);
    };
    addEventListener('click', onClick);
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('click', onClick);
      removeEventListener('keydown', onKey);
    };
  }, []);
  return { setOpen, setSetOpen, logOpen, setLogOpen };
}

export function Station() {
  const route = useRoute();
  const mode = useMode();
  const station = useAppState((s) => s.station);
  const dispatch = useDispatch();
  const { setOpen, setSetOpen, logOpen, setLogOpen } = useSetupMenus();
  const check = checkLine(useAppState((s) => s.watch.last)?.check ?? null);
  const log = mode === 'log';
  const armsEmpty = station.robot !== 'so101';
  // Loaded as fresh, the station stops being so the moment a run is saved or a logger episode arrives, without a reload.
  const untouched = useAppState((s) => s.packs.length === 0 && !s.watch.last);
  const fresh = !!station.fresh && untouched;

  return (
    <section className="view" id="v-station" hidden={route !== 'station'}>
      <div className="stn">
        <div className="row">
          <h2 className="mono">{station.name}</h2>
          <span className={fresh ? 'dot u' : 'dot s'}></span>
          <span className="muted" id="stconn">
            {fresh ? 'no run or logger episode yet' : log ? 'logger connected · 30 fps' : 'connected'}
          </span>
        </div>
        <div className="row modebar">
          {/* B11. Why the two modes show different controls. It lies in the gap under the row and moves nothing. */}
          <p className="muted modenote" id="modenote">
            {MODE_NOTE[mode]}
          </p>
          <div className="seg" id="stmode" role="radiogroup" aria-label="Mode">
            {(['drive', 'log'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                data-mode={m}
                data-tip={MODE_TIPS[m]}
                aria-checked={mode === m}
                onClick={() => dispatch({ type: 'mode/set', mode: m })}
              >
                {m === 'drive' ? 'Drive' : 'Watch'}
              </button>
            ))}
          </div>
          <div className="me" id="autowrap" hidden={log}>
            <button
              className="btn"
              id="autobtn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={setOpen}
              disabled={station.detectN !== null}
              onClick={(e) => {
                e.nativeEvent.stopPropagation();
                setSetOpen(!setOpen);
              }}
            >
              {'Setup '}
              <Caret />
            </button>
            <div className="menu" id="setmenu" role="menu" hidden={!setOpen}>
              <button type="button" role="menuitem" id="auto" onClick={() => dispatch({ type: 'station/autoDetectStart' })}>
                <b>Auto detect</b>
                <small>Finds the arms and cameras. Move the leader arm when asked.</small>
              </button>
              <span className="mlabel">Robot type</span>
              <div className="robots" role="group" aria-label="Supported robots">
                {ROBOT_CHIPS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="menuitemradio"
                    className={station.robot === c.id ? 'chip on' : 'chip'}
                    data-r={c.id}
                    aria-checked={station.robot === c.id}
                    onClick={() => dispatch({ type: 'station/setRobot', robot: c.id })}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <span className="mlabel">Policy runs on</span>
              <div className="robots" role="group" aria-label="Where the policy runs">
                {POLICY_HOSTS.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    role="menuitemradio"
                    className={station.policyHost === h.id ? 'chip on' : 'chip'}
                    data-p={h.id}
                    aria-checked={station.policyHost === h.id}
                    onClick={() => dispatch({ type: 'station/setPolicyHost', host: h.id })}
                  >
                    {h.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="me" id="logwrap" hidden={!log}>
            <button
              className="btn"
              id="logbtn"
              type="button"
              aria-haspopup="true"
              aria-expanded={logOpen}
              onClick={(e) => {
                e.nativeEvent.stopPropagation();
                setLogOpen(!logOpen);
              }}
            >
              {'Setup '}
              <Caret />
            </button>
            <div className="menu logmenu" id="logmenu" hidden={!logOpen} onClick={(e) => e.nativeEvent.stopPropagation()}>
              <span className="mlabel first">Add it to your control loop</span>
              <pre className="mono">{LOGGER_SNIPPET}</pre>
              <p className="muted">Or tell your agent: add the Aftershock logger to my control loop.</p>
              <span className="mlabel">Check</span>
              <p className={check.tone === 'none' ? 'muted' : 'lcheck'} id="lcheck" data-check={check.tone} style={check.tone === 'bad' ? BAD : undefined}>
                {check.text}
              </p>
            </div>
          </div>
        </div>
        <p className="muted" id="automsg" hidden={station.automsg.hidden}>
          {station.automsg.text}
        </p>
        <div className="hw">
          {station.hardware.map((card, i) => {
            const empty = card.arm && armsEmpty;
            return (
              <button
                key={card.title}
                type="button"
                className={'hwi' + (card.arm ? ' arm' : '') + (empty ? ' empty' : '')}
                onClick={() => dispatch({ type: 'station/toggleHardware', card: i })}
              >
                {/* A station nobody has set up has no picture of its cameras; the card keeps the room of one. */}
                {/* eslint-disable-next-line @next/next/no-img-element -- the prototype's plain img, sized by the card CSS */}
                {card.img ? <img src={card.img} alt="" /> : <span className="noimg" aria-hidden="true" />}
                <b>{card.title}</b>
                <span className={card.arm ? 'rn' : undefined}>{empty ? `${ROBOTS[station.robot].name} · not set up` : card.model}</span>
                <span className="mono more" hidden={!station.hwOpen[i]} data-drive={card.drive} data-log={card.log}>
                  {log ? card.log : card.drive}
                </span>
              </button>
            );
          })}
        </div>
        <Tasks />
      </div>
    </section>
  );
}
