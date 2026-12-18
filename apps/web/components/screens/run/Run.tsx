'use client';

import { useEffect, useRef, useState } from 'react';
import {
  FPS, MODE_NOTE_PARTS, armStateOf, PLANNER_TITLE, WATCH_MODEL, WATCH_PLANNER, clockText, driveButtons, driveKey, drivePill, isDriving, isReplayRunner, jumpNotice, localToday, plannerOptions, runName, savedLine, subOK, syncLine, uploadTrouble,
} from '@/lib/domain';
import { pickCameras } from '@/lib/ingest';
import { streamUrl } from '@/lib/runner-link';
import type { ApiAbSession } from '@/lib/contract';
import type { WatchAnswer } from '@/lib/server/ingest/contract';
import { clockNow, useActiveTask, useAppState, useDispatch, useMode, useRoute, useStore } from '@/lib/store';
import { useAbSessions } from '../../ab';
import { AB_OPTION, AbDialog, blindLine, imageFrame, nextSlot, postJson, revealed, sideOf, videoFrame } from './Ab';
import { Criteria } from './Criteria';
import { PlannerPanel } from './PlannerPanel';
import { RunnerDialog } from './RunnerDialog';
import { barSegs, countText, liveClock, pillOf, runnerSubtaskPill, subtaskPill } from './live';
import { useArmCommand } from './useArmCommand';
import { useArmReport } from './useArmReport';
import { useRunner } from './useRunner';

/** The live bar spans at least this many frames, as the demo's bar does. */
const BAR_MIN_FRAMES = 900;
/** How often, and for how long, the page asks for the run a runner just saved. The logger uploads it in the background. */
const ARRIVAL_POLL_MS = 2000;
const ARRIVAL_TRIES = 90;

/** One list for a station with no model run yet, so the selector hands back the same value each time. */
const NO_RUNS: never[] = [];

const play = (video: HTMLVideoElement | null) => void video?.play().catch(() => {});

export function Run() {
  const route = useRoute();
  const watch = useMode() === 'log';
  const task = useActiveTask();
  const run = useAppState((s) => s.run);
  const packs = useAppState((s) => s.packs);
  const runs = useAppState((s) => s.packs[s.review.pack]?.runs ?? NO_RUNS);
  const plannerSetup = useAppState((s) => s.planner);
  const dispatch = useDispatch();

  const { live, model, planner, refOpen } = run;
  const phase = live.phase;
  const subtasks = task.subtasks.map((s) => s.name);
  const canPlan = subOK(model, packs);
  const arrived = useAppState((s) => s.watch.arrived);
  const pill = pillOf(live, watch, arrived?.text);

  const video = useRef<HTMLVideoElement>(null);
  const demoVideo = useRef<HTMLVideoElement>(null);

  // B5. With a runner linked, the controls below drive it and the picture is its camera. Without one, the screen is the demo it was.
  const store = useStore();
  const stationName = useAppState((s) => s.station.name);
  const runner = useRunner(route === 'run' && !watch);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [uploaded, setUploaded] = useState(false);
  const status = watch ? null : runner.status;
  const sub = status ? runnerSubtaskPill(status, planner, subtasks) : subtaskPill(live, planner, subtasks);
  const driveState = status?.state ?? 'idle';
  const driving = isDriving(driveState);
  const buttons = driveButtons(driveState, runner.marking);
  useArmReport(stationName, armStateOf(status?.state ?? null, runner.marking));
  const takenFromList = useArmCommand(stationName, status?.state ?? null, runner.marking, () => runner.send('takeover'));
  const replay = status !== null && isReplayRunner(status);
  const camera = status?.cameras.length ? pickCameras(status.cameras).top : null;
  const jump = status ? jumpNotice(status) : null;
  const okButton = useRef<HTMLButtonElement>(null);

  // B14. An open A/B session decides which model runs next. The screen follows its order and names no model until a pair is done.
  const ab = useAbSessions(route === 'run' && !watch);
  const [abOpen, setAbOpen] = useState(false);
  const [abError, setAbError] = useState<string | null>(null);
  const session = watch ? undefined : ab.sessions?.find((x) => !x.ended);
  const slot = session ? nextSlot(session) : null;
  const side = session && slot ? sideOf(session, slot) : null;
  const finished = watch ? undefined : ab.sessions?.[0]?.ended ? ab.sessions[0] : undefined;
  /** The run that was started for a slot and is not filed yet, with the run ids that existed before it. */
  const pending = useRef<{ sessionId: string; pair: number; position: 0 | 1; known: Set<string | undefined> } | null>(null);
  /** True from the start of a session run until the server has filed it into its pair: the next run waits for that. */
  const [filing, setFiling] = useState(false);
  const takeSession = ab.take;

  useEffect(() => {
    if (!side || phase !== 'idle' || driving) return;
    if (model !== side.model) dispatch({ type: 'run/setModel', model: side.model });
    else if (planner !== side.planner) dispatch({ type: 'run/setPlanner', planner: side.planner });
  }, [side, model, planner, phase, driving, dispatch]);

  const abBegin = () => {
    if (!session || !slot || !side) return;
    setAbError(null);
    // The run is of the slot's model whatever the store held a moment ago: a press right after the last mark must not run the other side.
    if (model !== side.model) dispatch({ type: 'run/setModel', model: side.model });
    if (planner !== side.planner) dispatch({ type: 'run/setPlanner', planner: side.planner });
    pending.current = { sessionId: session.id, pair: slot.pair, position: slot.position, known: new Set(packs.flatMap((p) => p.runs.map((r) => r.id))) };
    setFiling(true);
    wantPhoto.current = { sessionId: session.id, pair: slot.pair, position: slot.position };
    // The demo's clip shows its first frame already; a runner's camera shows the run's first frame a moment after it starts.
    if (!status) keepPhoto(videoFrame(video.current));
  };

  const wantPhoto = useRef<{ sessionId: string; pair: number; position: 0 | 1 } | null>(null);
  const mjpeg = useRef<HTMLImageElement>(null);
  const refreshAb = ab.refresh;
  const keepPhoto = (jpeg: string | null) => {
    const want = wantPhoto.current;
    if (!want || !jpeg) return;
    wantPhoto.current = null;
    void postJson(`/api/ab/sessions/${want.sessionId}/photo`, { pair: want.pair, position: want.position, jpeg }).then((kept) => {
      if (kept.ok) void refreshAb();
    });
  };
  const runnerFrames = status?.episode?.t_frames ?? 0;
  useEffect(() => {
    if (wantPhoto.current && runnerFrames > 0) keepPhoto(imageFrame(mjpeg.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keepPhoto reads refs only
  }, [runnerFrames]);

  // A run saved for a slot gets its row id from the server a moment later; it is filed into its pair then.
  useEffect(() => {
    const wait = pending.current;
    if (!wait || !side) return;
    const run = packs.filter((p) => p.model === side.model && (p.planner ?? '') === side.planner).flatMap((p) => p.runs).find((r) => r.id && !wait.known.has(r.id));
    if (!run?.id) return;
    pending.current = null;
    void postJson<{ session: ApiAbSession }>(`/api/ab/sessions/${wait.sessionId}/runs`, { pair: wait.pair, position: wait.position, runId: run.id }).then((filed) => {
      if (filed.ok) takeSession(filed.body.session);
      else setAbError(filed.reason);
      setFiling(false);
    });
  }, [packs, side, takeSession]);

  const endAb = async () => {
    if (!session) return;
    const ended = await postJson<{ session: ApiAbSession }>(`/api/ab/sessions/${session.id}/end`, {});
    if (ended.ok) takeSession(ended.body.session);
    else setAbError(ended.reason);
  };

  const startRun = () => {
    setUploaded(false);
    abBegin();
    void runner.send('run', { model: side?.model ?? model, planner: (side ? side.planner : planner) || null, task: task.name }).then((started) => {
      // A start the runner refused made no run; the session must not wait for one.
      if (started) return;
      pending.current = null;
      wantPhoto.current = null;
      setFiling(false);
    });
  };
  const stopRun = () => {
    runner.stop();
    // Enter then saves the run as marked: the focus is on Success, and Tab moves it to Fail.
    setTimeout(() => okButton.current?.focus(), 0);
  };

  useEffect(() => {
    // Every screen stays mounted; only the Run screen may drive the robot.
    if (!status || route !== 'run') return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || target?.closest('input, select, textarea, dialog, [contenteditable]')) return;
      const action = driveKey(driveState, runner.marking, ev.key, ev.shiftKey);
      if (!action) return;
      ev.preventDefault();
      if (action === 'stop') stopRun();
      else void runner.send(action);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stopRun and runner.send act on the state named here
  }, [status !== null, driveState, runner.marking, route]);

  // The runner's logger uploads a saved run on its own; the page asks which runs arrived until this one is here.
  const saved = runner.saved;
  useEffect(() => {
    if (!saved || uploaded) return;
    let tries = 0;
    const id = setInterval(async () => {
      if (++tries > ARRIVAL_TRIES) return clearInterval(id);
      try {
        const response = await fetch(`/api/watch?after=${store.getState().watch.cursor}&today=${localToday()}`);
        if (!response.ok) return;
        const answer = (await response.json()) as WatchAnswer;
        dispatch({ type: 'server/watch', ...answer });
        if (answer.arrivals.length) {
          setUploaded(true);
          clearInterval(id);
        }
      } catch {
        // The server could not be reached; the next try asks again.
      }
    }, ARRIVAL_POLL_MS);
    return () => clearInterval(id);
  }, [saved, uploaded, store, dispatch]);

  const drivePillNow = status ? (runner.marking ? { className: 'pill', text: 'Stopped' } : drivePill(driveState)) : null;
  const shownPill = drivePillNow ?? pill;
  const frames = status?.episode?.t_frames ?? 0;
  const span = Math.max(BAR_MIN_FRAMES, frames);
  // The run lands in the model run of this model and planner, which need not be the one open in Review.
  const ownRuns = packs.find((p) => p.model === model && (p.planner ?? '') === planner && !p.ex && (p.pending || p.day === 'Today'))?.runs.length ?? 0;
  const driveCount = !status
    ? null
    : driving
      ? session && slot
        ? `${blindLine(session, slot)}${replay ? ' · REPLAY' : ''}`
        : `Run ${ownRuns + 1} · ${runName(model, planner)}${replay ? ' · REPLAY' : ''}`
      : saved
        ? savedLine(saved, replay, status.upload, uploaded)
        : null;
  const trouble = status && saved && !uploaded ? uploadTrouble(status.upload) : null;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (phase === 'running') play(v);
    else v.pause();
    if (phase === 'idle') v.currentTime = 0;
  }, [phase]);

  useEffect(() => {
    if (refOpen) play(demoVideo.current);
    else demoVideo.current?.pause();
  }, [refOpen]);

  return (
    <section className="view" id="v-run" hidden={route !== 'run'}>
      <div className="live">
        {/* B11. Why the controls of this screen differ between the two modes. */}
        <p className="muted runnote" id="runnote">
          {MODE_NOTE_PARTS[watch ? 'log' : 'drive'][0]}
          {watch && <span className="wide">{` ${MODE_NOTE_PARTS.log[1]}`}</span>}
        </p>
        {/* On a phone the second sentence does not fit above the toolbar; it goes under the last panel. */}
        {watch && (
          <p className="muted runnote narrow" id="runnote-b">
            {MODE_NOTE_PARTS.log[1]}
          </p>
        )}
        <div className="tool">
          <button
            type="button"
            className="tref"
            id="rtask"
            aria-pressed={refOpen}
            title="Show the success demo next to the live view"
            disabled={!task.demo}
            onClick={() => dispatch({ type: 'run/setRefOpen', open: !refOpen })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- next/image would change the markup the prototype baseline is compared against */}
            <img src={task.demo ? `${task.demo}.jpg` : undefined} alt="" hidden={!task.demo} />
            <span id="ltaskname">{task.name}</span>
          </button>
          <span className="grow" />
          <label className="sr" htmlFor="model">
            Model
          </label>
          <select
            id="model"
            value={model}
            disabled={phase !== 'idle' || driving}
            hidden={watch || !!session}
            onChange={(e) => (e.target.value === AB_OPTION ? setAbOpen(true) : dispatch({ type: 'run/setModel', model: e.target.value }))}
          >
            {run.models.map((m) => (
              <option key={m}>{m}</option>
            ))}
            {/* B14. The way into an A/B session, at the end of the list. */}
            <option value={AB_OPTION}>A/B session…</option>
          </select>
          <label className="sr" htmlFor="planner">
            Planner
          </label>
          <select
            id="planner"
            title={canPlan ? PLANNER_TITLE.ok : PLANNER_TITLE.blocked}
            value={planner}
            disabled={phase !== 'idle' || driving || !canPlan}
            hidden={watch || !!session}
            onChange={(e) => dispatch({ type: 'run/setPlanner', planner: e.target.value })}
          >
            {plannerOptions(plannerSetup).map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
          {session && (
            <span className="abline" id="abline">
              <b>{slot ? blindLine(session, slot) : 'A/B'}</b>
              <button type="button" className="chip" id="abend" disabled={phase !== 'idle' || driving || runner.marking} onClick={() => void endAb()}>
                End session
              </button>
            </span>
          )}
          <span className="muted" id="lmodel" hidden={!watch}>
            {`${WATCH_MODEL} + ${WATCH_PLANNER} · from your software`}
          </span>
          <button
            className="btn primary"
            id="lrun"
            type="button"
            hidden={watch}
            // With the runner lost, Run would start the demo beside a robot nobody can see; it waits for the runner or for Disconnect.
            disabled={(status ? runner.marking : phase === 'ended') || (filing && !driving && phase === 'idle') || (!status && runner.lost && phase === 'idle')}
            onClick={() => {
              if (status) return driving ? stopRun() : startRun();
              if (phase === 'idle') abBegin();
              dispatch({ type: phase === 'idle' ? 'run/start' : 'run/end' });
            }}
          >
            {status ? buttons.run : phase === 'idle' ? 'Run' : 'Stop'}
          </button>
        </div>
        <div className="cam">
          <video id="lvid" ref={video} src="img/run1_top.mp4" poster="img/run1_top.jpg" muted loop playsInline preload="auto" aria-label="Top camera" hidden={status !== null} />
          {status && camera && runner.link && (
            // eslint-disable-next-line @next/next/no-img-element -- a multipart MJPEG stream from the runner on this machine
            <img id="lmjpeg" className="mjpeg" ref={mjpeg} crossOrigin="anonymous" src={streamUrl(runner.link, camera)} alt={replay ? `Camera ${camera}, a recording played back by the runner` : `Camera ${camera}, live from the runner`} />
          )}
          {session && slot?.position === 1 && phase === 'idle' && !driving && !runner.marking && session.slots.find((x) => x.pair === slot.pair && x.position === 0)?.hasPhoto && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- a photo from this app's own API, drawn over the camera */}
              <img className="abphoto" id="abphoto" src={`/api/ab/sessions/${session.id}/photo?pair=${slot.pair}&position=0`} alt="The scene as the first run of this pair started" />
              <span className="abphotonote" id="abphotonote">
                Reset the scene to match this photo of the first run
              </span>
            </>
          )}
          <span className={shownPill.className} id="lpill">
            {shownPill.text}
          </span>
          {!watch && (
            <button type="button" className={status ? 'rconn on' : 'rconn'} id="rconn" aria-haspopup="dialog" title="Link this screen to a runner on this machine" onClick={() => setDialogOpen(true)}>
              {status ? (replay ? 'REPLAY runner connected' : 'Runner connected') : runner.link ? 'Runner not answering' : 'Runner: not connected'}
            </button>
          )}
          {replay && (
            <span className="replaymark" id="lreplay" title={status?.replay_label}>
              REPLAY
            </span>
          )}
          {driveState === 'syncing' && (
            <div className="lsync" id="lsync" role="status">
              <b>Syncing the leader arm</b>
              <span id="lsyncline">{syncLine(status?.sync)}</span>
              <div className="jbar" role="progressbar" aria-label="Handover sync" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((status?.sync?.progress ?? 0) * 100)}>
                <i style={{ width: `${(status?.sync?.progress ?? 0) * 100}%` }} />
              </div>
            </div>
          )}
          {!status && runner.lost && !watch && (
            <div className="lnotes" id="lnotes">
              <p id="rlost" role="alert">
                The runner stopped answering. The run it was on is not shown here until it answers again; the arm is under the runner&apos;s control, not this page&apos;s.
              </p>
            </div>
          )}
          {status && (takenFromList || jump || status.note || runner.error || trouble) && (
            <div className="lnotes" id="lnotes">
              {takenFromList && (
                <p id="ltaken" role="status">
                  Take over was pressed for this station in the station list. The runner was told to hand the arm to a person.
                </p>
              )}
              {jump && (
                <p id="ljump" role="status">
                  {jump}
                </p>
              )}
              {status.note && <p id="lnote">{status.note}</p>}
              {trouble && (
                <p id="lupload" role="alert">
                  {trouble}
                </p>
              )}
              {runner.error && (
                <p id="lerror" role="alert">
                  {runner.error}
                </p>
              )}
            </div>
          )}
          <span className="subp" id="lsub" hidden={!sub}>
            {sub && (
              <>
                <i className={`sw t${sub.index % 8}`} />
                {sub.name}
                {sub.planner && <small>{sub.planner}</small>}
              </>
            )}
          </span>
          <span className="clock mono" id="lclock">
            {status ? clockText(frames, status.fps || FPS) : liveClock(live)}
          </span>
          <div className="ref" id="lref" hidden={!refOpen}>
            <video id="lrefv" ref={demoVideo} src={task.demo ? `${task.demo}.mp4` : undefined} muted loop playsInline preload="none" />
            <span>Success demo</span>
            <button type="button" id="lrefx" aria-label="Hide demo" onClick={() => dispatch({ type: 'run/setRefOpen', open: false })}>
              ×
            </button>
          </div>
        </div>
        <div className="bar livebar" id="lbar">
          {status
            ? (driving || saved ? runner.segs : []).map(([driver, , len], i) => <i key={i} className={driver} style={{ width: `${(len / span) * 100}%` }} />)
            : barSegs(live).map((seg, i) => <i key={i} className={seg.driver} style={{ width: seg.width }} />)}
        </div>
        <div className="row">
          <span className="muted" id="lcount">
            {driveCount ?? (session && slot && phase !== 'idle' ? blindLine(session, slot) : countText(live, watch, runs, model, planner))}
          </span>
          {status && saved && uploaded && (
            <button type="button" className="chip" id="lopen" onClick={() => dispatch({ type: 'results/openRun', pack: store.getState().review.pack, run: store.getState().review.cur })}>
              Open in Review ›
            </button>
          )}
          <span className="grow" />
          {status && buttons.pause && (
            <button className="btn big" id="lpause" type="button" onClick={() => void runner.send('pause')}>
              {buttons.pause}
            </button>
          )}
          <button
            className="btn big"
            id="ltake"
            type="button"
            hidden={status ? !buttons.take : watch || phase !== 'running'}
            onClick={() => (status ? void runner.send(buttons.take === 'Take over' ? 'takeover' : 'handback') : dispatch({ type: 'run/takeOver' }))}
          >
            {status ? (buttons.take ?? 'Take over') : phase === 'running' && live.driver === 'human' ? 'Hand back' : 'Take over'}
          </button>
          <button
            className="btn big ok"
            id="lok"
            ref={okButton}
            type="button"
            hidden={status ? !buttons.mark : watch || phase !== 'ended'}
            onClick={() => (status ? void runner.mark('success') : dispatch({ type: 'run/save', outcome: 's', clock: clockNow() }))}
          >
            Success
          </button>
          <button
            className="btn big bad"
            id="lfail"
            type="button"
            hidden={status ? !buttons.mark : watch || phase !== 'ended'}
            onClick={() => (status ? void runner.mark('failure') : dispatch({ type: 'run/save', outcome: 'f', clock: clockNow() }))}
          >
            Fail
          </button>
          {status && buttons.mark && (
            <button className="btn big" id="labort" type="button" title="Save the run as aborted: it counts as neither a success nor a failure" onClick={() => void runner.mark('aborted')}>
              Aborted
            </button>
          )}
        </div>
        {(session || finished || abError) && (
          <div className="absum" id="absum">
            {session && <p className="muted">{`${session.evaluator} · ${session.lightingNote || 'no lighting note'} · criteria version ${session.criteriaVersion} · seed ${session.seed}`}</p>}
            {(session ?? finished) && revealed((session ?? finished)!).map((text) => <p key={text}>{text}</p>)}
            {!session && finished && (
              <p id="abdone">
                {`A/B session finished: ${finished.pairs} ${finished.pairs === 1 ? 'pair' : 'pairs'}. `}
                <a href="#results">The paired result is on Results</a>
              </p>
            )}
            {abError && (
              <p className="rerror" id="aberr" role="alert">
                {abError}
              </p>
            )}
          </div>
        )}
        <Criteria watch={watch} />
        <PlannerPanel hidden={watch} subtasks={subtasks} labeledRuns={runs.length} />
      </div>
      <AbDialog open={abOpen} onClose={() => setAbOpen(false)} models={run.models} packs={packs} planner={plannerSetup} onStarted={takeSession} />
      <RunnerDialog open={dialogOpen} onClose={() => setDialogOpen(false)} runner={runner} station={stationName} />
    </section>
  );
}
