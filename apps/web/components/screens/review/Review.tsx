'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import {
  FAILURE_EVENT_LABEL, FPS, MAX_FAILURE_EVENTS, OUTCOME_TEXT, autoLabel, spanAt, boundaries, boundaryFrom, fs, isUnlabelled, nextUnlabelled, outcomeOf, shortcutFor,
  type EpisodeFlag, type Pack, type PlayerEvent, type Run, type ShortcutAction, type SubtaskAgreement,
} from '@/lib/domain';
import { FAILURE_EVENT_KINDS, type OutcomeCounts, type RunOutcome } from '@/lib/contract';
import { SYNC_EVENT, reviewHash, runsShown, subtaskNames, useAppState, useDispatch, useRoute, type AppState } from '@/lib/store';
import { Charts } from './Charts';
import type { MenuKey } from './Dropdown';
import { EditPanel } from './EditPanel';
import { Lanes, type Tip } from './Lanes';
import { useRunMedia } from './media';
import { RunList } from './RunList';
import { ShortcutSheet } from './ShortcutSheet';
import { usePlayer } from './usePlayer';

/** How many messages the live region keeps; older ones leave, which a region of additions does not announce. */
const HEARD = 4;

/** Review of a station with no run yet says where runs come from, instead of an empty list beside an empty stage. */
export function Review() {
  const none = useAppState((s) => s.packs.length === 0);
  const route = useRoute();
  if (!none) return <ReviewOfPacks />;
  return (
    <section className="view" id="v-review" hidden={route !== 'review'}>
      <div className="none" id="rnone">
        <b>No runs on this station yet</b>
        <p>
          Start a run on <a href="#run">Run</a>, or log episodes from your own software in Watch mode on <a href="#station">Station</a>. Every run lands here to review.
        </p>
      </div>
    </section>
  );
}

function ReviewOfPacks() {
  const route = useRoute();
  const packs = useAppState((s) => s.packs);
  const review = useAppState((s) => s.review);
  const dispatch = useDispatch();
  const [open, setOpen] = useState<MenuKey | null>(null);
  const [tip, setTip] = useState<Tip>({ on: false, text: '', x: 0, y: 0 });
  /** Bumped when the open run is picked or judged again, which rewinds the stage even if the run is the same. */
  const [rewinds, setRewinds] = useState(0);
  /**
   * What a screen reader is told: a save, an undo, a redo. Each message is its own element and the region announces additions
   * only, so "Saved", which follows a change within milliseconds, queues behind "Undo" instead of replacing it unread.
   */
  const [said, setSaid] = useState<{ n: number; text: string }[]>([]);
  const say = (text: string) => setSaid((was) => [...was, { n: (was.at(-1)?.n ?? 0) + 1, text }].slice(-HEARD));

  useEffect(() => {
    const close = () => setOpen(null);
    addEventListener('click', close);
    return () => removeEventListener('click', close);
  }, []);

  // The store saves for every screen; only a change made here is announced here.
  const onReview = route === 'review';
  /** True while a change waits for the server. The control row shows it, and every save asks the pack's facts again. */
  const [saving, setSaving] = useState(false);
  const [saves, setSaves] = useState(0);
  useEffect(() => {
    if (!onReview) return;
    const saved = (e: Event) => {
      const busy = (e as CustomEvent<boolean>).detail;
      setSaving(busy);
      if (busy) return;
      say('Saved');
      setSaves((n) => n + 1);
    };
    document.addEventListener(SYNC_EVENT, saved);
    return () => document.removeEventListener(SYNC_EVENT, saved);
  }, [onReview]);

  const pack = packs[review.pack];
  // What only the server can say about the open pack: the chip counts, the suspect runs and the flagged episodes.
  const packId = pack.id;
  const packRuns = pack.runs.length;
  useEffect(() => {
    if (!onReview || !packId) return;
    let current = true;
    const get = <T,>(path: string) => fetch(path).then((r) => (r.ok ? (r.json() as Promise<T>) : null), () => null);
    void Promise.all([
      get<{ packs: OutcomeCounts[] }>(`/api/review/counts?pack=${packId}`),
      get<{ suspects: string[]; agreement: SubtaskAgreement[] }>(`/api/review/agreement?pack=${packId}`),
      get<{ flagged: { runId: string; flags: EpisodeFlag[] }[] }>(`/api/review/flags?pack=${packId}`),
    ]).then(([counts, agreement, flags]) => {
      if (!current) return;
      const flagged = (flags?.flagged ?? []).map(({ runId, flags: of }) => ({ runId, flags: of }));
      dispatch({ type: 'server/facts', facts: { packId, counts: counts?.packs[0] ?? null, suspects: agreement?.suspects ?? [], flagged } });
    });
    return () => {
      current = false;
    };
  }, [onReview, packId, packRuns, saves, dispatch]);

  // A bulk action changes nothing on the page until the server answers; the answer is what is announced.
  const bulkChanged = review.lastBulk?.length ?? null;
  const bulkSeen = useRef<string[] | null>(null);
  useEffect(() => {
    if (review.lastBulk && review.lastBulk !== bulkSeen.current) say(`${bulkChanged} ${bulkChanged === 1 ? 'run' : 'runs'} changed`);
    bulkSeen.current = review.lastBulk;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.lastBulk]);

  const run = pack.runs.find((r) => r.e === review.cur);
  const toggle = (k: MenuKey) => setOpen(open === k ? null : k);
  const select = (e: number) => {
    dispatch({ type: 'review/select', run: e });
    setRewinds(rewinds + 1);
    scrollTo(0, 0);
  };

  return (
    <>
      <section className={review.detail ? 'view detail' : 'view'} id="v-review" hidden={route !== 'review'}>
        <RunList
          packs={packs}
          pack={review.pack}
          review={review}
          menuOpen={open === 'pack'}
          onToggleMenu={() => toggle('pack')}
          onCloseMenu={() => setOpen(null)}
          onSelect={select}
          onSay={say}
        />
        {run && (
          <Stage
            run={run}
            pack={pack}
            review={review}
            stageKey={`${route}:${review.pack}:${review.cur}:${rewinds}:${review.rev}`}
            open={open}
            onToggle={toggle}
            onCloseMenus={() => setOpen(null)}
            onRewind={() => setRewinds(rewinds + 1)}
            picked={rewinds > 0}
            onSelect={select}
            onSay={say}
            saving={saving}
            saves={saves}
            onTip={(t) => setTip(t ? { on: true, ...t } : { ...tip, on: false })}
          />
        )}
      </section>
      <div className="tip" id="tip" hidden={!tip.on} style={{ left: tip.x, top: tip.y }}>
        {tip.text}
      </div>
      <div className="sr" id="rlive" role="log" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {said.map((message) => (
          <span key={message.n}>{message.text}</span>
        ))}
      </div>
    </>
  );
}

const SplitNums = ({ a, b }: { a: number; b: number }) => (
  <>
    <td>{fs(a)}</td>
    <td>{fs(b)}</td>
    <td>{fs(b - a)}</td>
    <td className="fr">{`${b - a} f`}</td>
  </>
);

interface StageProps {
  run: Run;
  pack: Pack;
  review: AppState['review'];
  /** Changes whenever the stage starts over: another run, another pack, coming back to the screen, a rewind. */
  stageKey: string;
  open: MenuKey | null;
  onToggle: (k: MenuKey) => void;
  onCloseMenus: () => void;
  onRewind: () => void;
  /** A run was picked or judged on this screen since the page loaded, so the address may follow the stage. */
  picked: boolean;
  onSelect: (run: number) => void;
  onSay: (text: string) => void;
  saving: boolean;
  /** Counts the saves, so what is read from the server about the open run is read again after each. */
  saves: number;
  onTip: (tip: Pick<Tip, 'text' | 'x' | 'y'> | null) => void;
}

interface Override {
  from: RunOutcome;
  to: RunOutcome;
  at: string;
  by: string;
}
const WHEN = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

function Stage({ run, pack, review, stageKey, open, onToggle, onCloseMenus, onRewind, picked, onSelect, onSay, saving, saves, onTip }: StageProps) {
  const dispatch = useDispatch();
  const route = useRoute();
  const tasks = useAppState((s) => s.tasks);
  const subtasks = subtaskNames(tasks);
  const labels = run.labels ?? autoLabel(run, subtasks);
  const top = useRef<HTMLVideoElement>(null);
  const wrist = useRef<HTMLVideoElement>(null);
  const rname = useRef<HTMLSpanElement>(null);
  const nameAtFocus = useRef('');
  const [adding, setAdding] = useState<MenuKey[]>([]);
  const [editKey, setEditKey] = useState(0);
  const [sheet, setSheet] = useState(false);

  // A run with stored camera files plays its own video; every other run keeps the demo clip.
  const media = useRunMedia(run);
  const title = run.name || 'Run #' + run.e;
  const ready = useAppState((s) => s.ready);
  const started = useRef(false);
  useEffect(() => {
    // The first stage is drawn before the videos load, so they keep their posters. A seek at startup would swap
    // each poster for a composited video frame, and the page around it then rasters differently from the prototype.
    if (started.current) {
      if (top.current) top.current.currentTime = 0;
      if (wrist.current) wrist.current.currentTime = 0;
    }
    started.current = ready;
    if (rname.current && document.activeElement !== rname.current) rname.current.textContent = title;
    // The name is only written back when the stage starts over, never while it is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageKey]);

  const { player, send } = usePlayer(top, wrist, stageKey, run.n);
  const { playback, frame, rate } = player;
  const going = playback.phase === 'playing' || (playback.phase === 'seeking' && playback.resume);
  const frac = run.n ? frame / run.n : 0;
  /** Set by the first thing the viewer does to the player. Until then the address stays as it was typed. */
  const acted = useRef(false);
  const act = (event: PlayerEvent) => {
    acted.current = true;
    send(event);
  };

  const asked = useRef(0);
  const seek = review.seek;
  useEffect(() => {
    if (!seek || seek.n === asked.current) return;
    asked.current = seek.n;
    if (seek.t > 0) send({ type: 'seek', frame: seek.t * FPS });
  }, [seek, send]);

  // The address names the open run and where it is paused, so it can be shared. It is replaced, never pushed: Back still leaves Review.
  const held = playback.phase === 'paused';
  useEffect(() => {
    if (route !== 'review' || !run.id || !held || !(picked || acted.current)) return;
    history.replaceState(null, '', reviewHash(run.id, frame / FPS));
  }, [route, run.id, held, frame, picked]);

  /** The dropdown a pick came from. The panel is drawn afresh after a pick, so the focus is put back on that dropdown's button. */
  const refocus = useRef<MenuKey | null>(null);
  const resetEdit = (from?: MenuKey) => {
    onCloseMenus();
    setAdding([]);
    setEditKey((k) => k + 1);
    refocus.current = from ?? null;
  };
  useEffect(() => {
    if (refocus.current === null) return;
    document.querySelector<HTMLElement>(`#editp [data-dd="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [editKey]);
  const judge = (outcome: 's' | 'f') => {
    dispatch({ type: 'review/setOutcome', outcome });
    resetEdit();
    onRewind();
  };
  const toggleEdit = () => {
    dispatch({ type: 'review/toggleEdit' });
    resetEdit();
  };
  const take = labels.drive.find((d) => d[0] === 'e');
  const outcome = outcomeOf(run);
  const unlabelled = isUnlabelled(run);
  const rescues = run.review?.rescues ?? [];
  const events = run.review?.events ?? [];
  const quality = run.review?.quality ?? null;
  const excluded = !!run.review?.excluded;
  const replay = run.review?.replay;
  const corrections = run.review?.corrections ?? [];
  const hasNext = nextUnlabelled(pack.runs, run.e) !== null;
  const confirm = () => {
    if (!unlabelled) return;
    dispatch({ type: 'review/confirm' });
    onSay('Labels confirmed');
  };
  const setQuality = (q: number | null) => {
    if (!run.review) return;
    dispatch({ type: 'review/setQuality', quality: q });
    onSay(q === null ? 'Quality cleared' : `Quality ${q} of 5`);
  };
  const toNextUnlabelled = () => {
    if (!hasNext) return onSay('No other unlabelled run');
    dispatch({ type: 'review/nextUnlabelled' });
    onRewind();
    scrollTo(0, 0);
  };

  // B15. Every change of the outcome made by hand, read when the drawer shows it and again after each save.
  const [overrides, setOverrides] = useState<{ id: string; list: Override[] } | null>(null);
  const runId = run.id;
  useEffect(() => {
    if (!review.showInfo || !runId) return;
    let current = true;
    fetch(`/api/runs/${runId}/overrides`)
      .then((r) => (r.ok ? (r.json() as Promise<{ overrides: Override[] }>) : null))
      .then((body) => current && body && setOverrides({ id: runId, list: body.overrides }))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [review.showInfo, runId, saves, outcome]);
  const log = overrides && overrides.id === runId ? overrides.list : [];

  const toBoundary = (direction: -1 | 1) => act({ type: 'seek', frame: boundaryFrom(boundaries([...labels.drive, ...labels.task]), frame, direction) });
  const toRun = (by: -1 | 1) => {
    const shown = runsShown(pack.runs, review.filter, review.facts);
    const next = shown[shown.findIndex((r) => r.e === run.e) + by];
    if (next) onSelect(next.e);
  };
  const keys: Record<ShortcutAction, () => void> = {
    playPause: () => act({ type: 'toggle' }),
    frameBack: () => act({ type: 'step', frames: -1 }),
    frameForward: () => act({ type: 'step', frames: 1 }),
    secondBack: () => act({ type: 'step', frames: -FPS }),
    secondForward: () => act({ type: 'step', frames: FPS }),
    slower: () => act({ type: 'slower' }),
    pause: () => act({ type: 'pause' }),
    faster: () => act({ type: 'faster' }),
    prevBoundary: () => toBoundary(-1),
    nextBoundary: () => toBoundary(1),
    nextRun: () => toRun(1),
    prevRun: () => toRun(-1),
    success: () => judge('s'),
    fail: () => judge('f'),
    edit: toggleEdit,
    undo: () => {
      dispatch({ type: 'review/undo' });
      onSay('Undo');
    },
    redo: () => {
      dispatch({ type: 'review/redo' });
      onSay('Redo');
    },
    sheet: () => setSheet((on) => !on),
    confirm,
    nextUnlabelled: toNextUnlabelled,
    select: () => dispatch({ type: 'review/toggleSel', run: run.e }),
    quality1: () => setQuality(1),
    quality2: () => setQuality(2),
    quality3: () => setQuality(3),
    quality4: () => setQuality(4),
    quality5: () => setQuality(5),
    quality0: () => setQuality(null),
  };
  const latest = useRef({ keys, blocked: open !== null || sheet });
  useEffect(() => {
    latest.current = { keys, blocked: open !== null || sheet };
  });
  useEffect(() => {
    if (route !== 'review') return;
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutFor(e);
      const el = e.target as Element | null;
      // In a text field every key is text, and an open menu or the sheet owns the keyboard.
      if (!shortcut || latest.current.blocked || el?.closest?.('input, textarea, select, [contenteditable], dialog, [role="menu"]')) return;
      // Space on a focused button presses that button. A run row is the exception: there Space plays, as everywhere else on the screen.
      if (shortcut.key === ' ' && el?.closest?.('button:not(.run), a, summary')) return;
      e.preventDefault();
      latest.current.keys[shortcut.action]();
    };
    // A button is pressed when Space comes up, so without this the row under the focus would be picked again after the key has played.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' && !latest.current.blocked && (e.target as Element | null)?.closest?.('.run')) e.preventDefault();
    };
    addEventListener('keydown', onKey);
    addEventListener('keyup', onKeyUp);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('keyup', onKeyUp);
    };
  }, [route]);

  return (
    <>
      <div className="stage">
        <button className="back" id="back" type="button" onClick={() => dispatch({ type: 'review/setDetail', detail: false })}>
          {'‹ Runs '}
          <span className="mono muted" id="backrun">
            {run.name || '#' + run.e}
          </span>
        </button>
        <div className="rhead">
          <span
            id="rname"
            ref={rname}
            contentEditable="plaintext-only"
            suppressContentEditableWarning
            spellCheck={false}
            title="Click to rename"
            role="textbox"
            aria-label="Run name"
            onInput={(e) => dispatch({ type: 'review/rename', name: e.currentTarget.textContent ?? '' })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            onFocus={() => {
              nameAtFocus.current = run.name ?? '';
            }}
            onBlur={(e) => {
              if (!e.currentTarget.textContent?.trim()) e.currentTarget.textContent = 'Run #' + run.e;
              dispatch({ type: 'review/renameEnd', from: nameAtFocus.current });
            }}
          />
          <span className="mono muted" id="rwhen">{`${pack.day}, ${run.t}`}</span>
        </div>
        <div className="vids">
          <video
            id="vtop"
            ref={top}
            preload="auto"
            src={media ? media.top : 'img/run1_top.mp4'}
            poster={media ? undefined : 'img/run1_top.jpg'}
            data-camera={media?.cameras.top}
            muted
            playsInline
          />
          <video
            id="vwr"
            ref={wrist}
            className="pip"
            preload="auto"
            src={media ? (media.pip ?? undefined) : 'img/run1_wrist.mp4'}
            poster={media ? undefined : 'img/run1_wrist.jpg'}
            hidden={media?.pip === null}
            muted
            playsInline
          />
        </div>
        <Lanes
          run={run}
          labels={labels}
          review={run.review}
          editing={review.editing}
          drag={review.drag}
          frac={frac}
          frame={frame}
          onTip={onTip}
          onEdited={() => resetEdit()}
          onScrub={(f) => act({ type: 'seek', frame: f * run.n })}
        />
        <div className="row ctrls">
          <button className="btn" id="play" type="button" aria-label={going ? 'Pause' : 'Play'} onClick={() => act({ type: 'toggle' })}>
            {going ? '❚❚' : '▶'}
          </button>
          <span className="mono muted" id="rt">{`${(frame / FPS).toFixed(1)} s`}</span>
          <span className="rmeta mono muted" id="rmeta">
            <span id="rframe" title="Frame">{`f ${frame}`}</span>
            <button type="button" id="rrate" aria-label={`Speed ${rate}x`} title="Playback speed" onClick={() => send({ type: 'nextRate' })}>
              {`${rate}x`}
            </button>
            <button type="button" id="keys" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" aria-haspopup="dialog" onClick={() => setSheet(true)}>
              ?
            </button>
          </span>
          <span className="grow">
            <span className="rsaved muted" id="rsaved" data-state={saving ? 'saving' : 'saved'}>
              {saving ? 'Saving…' : 'Saved'}
            </span>
            {(replay || outcome === 'completed_with_help' || outcome === 'aborted' || unlabelled || quality !== null || excluded) && (
              <span className="rtags" id="rtags">
                {replay && <span className="tag replay" data-tag="replay" title={replay}>REPLAY</span>}
                {outcome === 'completed_with_help' && <span className="tag" data-tag="help">with help</span>}
                {outcome === 'aborted' && <span className="tag" data-tag="aborted">aborted</span>}
                {unlabelled && <span className="tag" data-tag="proposed">proposed</span>}
                {quality !== null && <span className="tag" data-tag="quality">{`quality ${quality}`}</span>}
                {excluded && <span className="tag" data-tag="excluded">excluded</span>}
              </span>
            )}
          </span>
          {unlabelled && (
            <button className="btn" id="rconfirm" type="button" title="Confirm the proposed outcome and labels (C)" onClick={confirm}>
              Confirm
            </button>
          )}
          {hasNext && (
            <button className="btn" id="rnext" type="button" title="Go to the next unlabelled run (U)" onClick={toNextUnlabelled}>
              Next unlabelled
            </button>
          )}
          <button
            className={outcome === 'autonomous_success' || outcome === 'completed_with_help' ? 'btn ok on' : 'btn ok'}
            id="rok"
            type="button"
            aria-pressed={outcome === 'autonomous_success' || outcome === 'completed_with_help'}
            onClick={() => judge('s')}
          >
            Success
          </button>
          <button className={outcome === 'failed' ? 'btn bad on' : 'btn bad'} id="rfail" type="button" aria-pressed={outcome === 'failed'} onClick={() => judge('f')}>
            Fail
          </button>
          <button className={review.editing ? 'iconbtn on' : 'iconbtn'} id="edit" type="button" aria-label="Edit" aria-pressed={review.editing} title="Edit" onClick={toggleEdit}>
            ✎
          </button>
          <button
            className={review.showInfo ? 'iconbtn on' : 'iconbtn'}
            id="info"
            type="button"
            aria-label="Details"
            aria-pressed={review.showInfo}
            title="Details"
            onClick={() => dispatch({ type: 'review/toggleInfo' })}
          >
            ⓘ
          </button>
        </div>
        <div className="editp" id="editp" key={`${editKey}:${review.rev}`} hidden={!review.editing}>
          {review.editing && (
            <EditPanel
              run={run}
              labels={labels}
              review={run.review}
              subtasks={subtasks}
              reasons={review.ftypes}
              open={open}
              adding={adding}
              onToggle={onToggle}
              onAdd={(k) => setAdding([...adding, k])}
              onReset={resetEdit}
            />
          )}
        </div>
        {review.editing && rescues.length > 0 && (
          // B16. A box of a known height, so the manifest can say exactly where it is: 62 px and 48 px for each rescue.
          <div className="editp rsplit" id="rsplit" style={{ height: 62 + 48 * rescues.length }}>
            <table className="et">
              <thead>
                <tr>
                  <th>Inside the rescue</th>
                  <th>Start</th>
                  <th>End</th>
                  <th>Length</th>
                  <th className="fr">Frames</th>
                </tr>
              </thead>
              <tbody>
                {rescues.map((r, k) => (
                  <Fragment key={k}>
                    <tr data-part="recovery">
                      <td>
                        <i className="sw e rec" />
                        Recovery
                      </td>
                      <SplitNums a={r.start} b={r.split} />
                    </tr>
                    <tr data-part="correction">
                      <td>
                        <i className="sw e" />
                        Correction
                      </td>
                      <SplitNums a={r.split} b={r.end} />
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {review.editing && run.review && (
          // B6. A box of a known height, so the manifest can say exactly where it is: 86 px and 24 px for each event.
          <div className="editp revents" id="revents" style={{ height: 62 + 24 * (events.length + 1) }}>
            <table className="et">
              <thead>
                <tr>
                  <th>Failure events</th>
                  <th>Time</th>
                  <th>Subtask</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {events.map((x) => (
                  <tr key={x.id} data-event={x.id}>
                    <td>
                      <i className={`emk k-${x.kind}`} />
                      {FAILURE_EVENT_LABEL[x.kind]}
                    </td>
                    <td>{fs(x.frame)}</td>
                    <td>{spanAt(labels.task, x.frame)?.[0] || '?'}</td>
                    <td>
                      <button
                        type="button"
                        className="tdel"
                        data-del-event={x.id}
                        aria-label={`Delete ${FAILURE_EVENT_LABEL[x.kind]} at ${fs(x.frame)}`}
                        title="Delete"
                        onClick={() => {
                          dispatch({ type: 'review/deleteEvent', id: x.id });
                          onSay(`${FAILURE_EVENT_LABEL[x.kind]} event deleted`);
                        }}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={4}>
                    {FAILURE_EVENT_KINDS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className="add"
                        data-add-event={kind}
                        title="Places the event at the play-head"
                        disabled={events.length >= MAX_FAILURE_EVENTS}
                        onClick={() => {
                          dispatch({ type: 'review/addEvent', id: crypto.randomUUID(), kind, frame });
                          onSay(`${FAILURE_EVENT_LABEL[kind]} event placed at ${fs(Math.min(frame, Math.max(0, run.n - 1)))}`);
                        }}
                      >
                        {`+ ${FAILURE_EVENT_LABEL[kind]}`}
                      </button>
                    ))}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <Charts media={media} frames={run.n} frame={frame} onSeek={(f) => act({ type: 'seek', frame: f })} />
        <ShortcutSheet open={sheet} onClose={() => setSheet(false)} />
      </div>
      <aside className="drawer" id="drawer" hidden={!review.showInfo}>
        <dl>
          <dt>Run</dt>
          <dd className="mono">{'#' + run.e}</dd>
          <dt>Started</dt>
          <dd className="mono">{`${pack.day}, ${run.t}`}</dd>
          <dt>Length</dt>
          <dd className="mono">{`${fs(run.n)} · ${run.n} frames`}</dd>
          {pack.batch && (
            <>
              <dt>Batch</dt>
              <dd>{pack.batch}</dd>
            </>
          )}
          <dt>Model</dt>
          <dd>{pack.model}</dd>
          {take && (
            <>
              <dt>Takeover</dt>
              <dd className="mono">{fs(take[1])}</dd>
            </>
          )}
          {replay && (
            <>
              <dt>Source</dt>
              <dd id="rsource">{replay}</dd>
            </>
          )}
          {corrections.map((c, i) => (
            <Fragment key={i}>
              <dt>{corrections.length > 1 ? `Jump ${i + 1}` : 'Jump'}</dt>
              <dd className="mono" data-jump={i}>{`${c.jumpDeg.toFixed(1)}° at ${fs(c.start)}${c.flagged ? ' · flagged, left out of packs' : ''}`}</dd>
            </Fragment>
          ))}
        </dl>
        {/* B3. A box of a known height, so the manifest can say exactly where it is. */}
        <div className="rq" id="rquality">
          <span className="rql" id="rqlabel">
            Quality
          </span>
          <span className="rqs" role="radiogroup" aria-labelledby="rqlabel">
            {[1, 2, 3, 4, 5].map((q) => (
              <button key={q} type="button" role="radio" aria-checked={quality === q} className={quality === q ? 'cjoint on' : 'cjoint'} data-q={q} disabled={!run.review} onClick={() => setQuality(quality === q ? null : q)}>
                {q}
              </button>
            ))}
          </span>
          <button
            type="button"
            className={excluded ? 'chip on' : 'chip'}
            id="rexcl"
            aria-pressed={excluded}
            disabled={!run.review}
            title="An excluded run is left out of every training pack"
            onClick={() => {
              dispatch({ type: 'review/setExcluded', run: run.e, excluded: !excluded });
              onSay(excluded ? 'Back in the packs' : 'Excluded from packs');
            }}
          >
            {excluded ? 'Excluded from packs' : 'Exclude from packs'}
          </button>
        </div>
        {log.length > 0 && (
          <div className="rlog" id="roverrides">
            <span className="rql">Outcome changed by hand</span>
            <ol>
              {log.map((o, i) => (
                <li key={i}>
                  <span>{`${OUTCOME_TEXT[o.from]} to ${OUTCOME_TEXT[o.to]}`}</span>
                  <span className="mono muted">{`${o.by} · ${WHEN.format(new Date(o.at))}`}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </aside>
    </>
  );
}
