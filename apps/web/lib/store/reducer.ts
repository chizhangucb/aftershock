import {
  ACCOUNT, AUTO_DETECT_SECONDS, DEMO_MEDIA, NEW_CRIT, NEW_SUBTASK, RECORD_DEMO_COUNT, ROBOTS, ROBOT_NOTE_SUFFIX,
  autoDetectText, autoLabel, firstPassFailure, dayShown, isRescued, mixText, newTask, picked, pickedSel, plannerOptions,
  promptText, recipeCounts, recipeName, runPack, sourceRows, subOK, subtaskRename, trainName, failFrame, midFrame, nextUnlabelled, outcomeOf, sortEvents, MAX_FAILURE_EVENTS,
  type Outcome, type Run, type RunLabels, type Seg,
} from '../domain';
import { outcomeFromLook, type ApiRun, type LabelMark } from '../contract';
import type { Action } from './actions';
import { activeTask, parseLink, parseTheme, runsShown, subtaskNames, type AppState, type Link, type Route } from './state';

type Slice = keyof AppState;

/**
 * Runs `fn` on a copy of the state in which the named slices are deep-cloned and safe to mutate.
 * Slices that are not named are shared with the previous state and must only be read or reassigned.
 */
function mut(state: AppState, slices: Slice[], fn: (d: AppState) => void): AppState {
  const d: AppState = { ...state };
  const cloned = d as unknown as Record<Slice, unknown>;
  for (const k of slices) cloned[k] = structuredClone(state[k]);
  fn(d);
  return d;
}

/** The pack open in Review; none on a station that has no model run yet. */
const curPack = (d: AppState): AppState['packs'][number] | undefined => d.packs[d.review.pack];
const curRuns = (d: AppState): Run[] => curPack(d)?.runs ?? [];

function labelsOf(d: AppState, run: Run): RunLabels {
  return (run.labels ??= autoLabel(run, subtaskNames(d.tasks)));
}

function curRun(d: AppState): Run | undefined {
  const run = curRuns(d).find((r) => r.e === d.review.cur);
  if (run) labelsOf(d, run);
  return run;
}

function labelPack(d: AppState, pack: number) {
  d.packs[pack]?.runs.forEach((r) => labelsOf(d, r));
}

const needsLabels = (state: AppState, pack: number) => !!state.packs[pack]?.runs.some((r) => !r.labels);

function keepValidPlanner(d: AppState) {
  const ok = plannerOptions(d.planner).some((o) => o.value === d.run.planner && !o.disabled);
  if (!ok || !subOK(d.run.model, d.packs)) d.run.planner = '';
}

function idle(d: AppState) {
  d.run.live = { phase: 'idle' };
  if (!subOK(d.run.model, d.packs)) d.run.planner = '';
}

function takeOver(d: AppState) {
  const live = d.run.live;
  if (live.phase !== 'running') return;
  live.driver = live.driver === 'human' ? 'policy' : 'human';
  live.segs.push([live.driver === 'human' ? 'e' : 'b', live.t, 0]);
  if (live.driver === 'human') d.run.takeovers++;
}

function endLive(d: AppState) {
  const live = d.run.live;
  if (live.phase !== 'running') return;
  d.run.live = { phase: 'ended', id: live.id, t: live.t, segs: live.segs, len: live.len };
}

/** Files the finished live run into the pack of the model + planner pair that ran it. */
function saveRun(d: AppState, outcome: Outcome, clock: string) {
  const live = d.run.live;
  if (live.phase !== 'ended') return;
  const i = runPack(d.packs, d.review.pack, d.run.model, d.run.planner);
  const moved = i !== d.review.pack;
  if (moved) {
    d.review.pack = i;
    d.review.filter = 'all';
  }
  const runs = d.packs[i].runs;
  const run: Run = { e: runs.length, o: outcome, n: live.t, t: clock, s: live.segs.filter((s) => s[2]), tr: false };
  labelsOf(d, run);
  runs.push(run);
  if (moved) d.review.cur = run.e;
}

function setPack(d: AppState, pack: number) {
  // The facts are one pack's. Picking the pack that is already open keeps them: nothing would ask for them again.
  if (d.review.pack !== pack) d.review.facts = null;
  d.review.pack = pack;
  d.review.sel = [];
  d.review.anchor = null;
  labelPack(d, pack);
  d.review.filter = 'all';
  const runs = d.packs[pack]?.runs ?? [];
  d.review.cur = (runs.find((r) => r.o === 'f') ?? runs[0])?.e ?? 0;
}

function setRoute(d: AppState, route: Route | null) {
  d.route = route;
  if (route === 'run') {
    if (d.run.live.phase === 'idle') {
      keepValidPlanner(d);
      idle(d);
    }
  } else idle(d);
  if (route === 'results') labelPack(d, d.results.sel);
}

/** Shows what a link asks for. A run id no pack holds changes nothing, so Review keeps the run it had. */
function openLink(d: AppState, link: Link) {
  setRoute(d, link.route);
  if (!link.run) return;
  const pack = d.packs.findIndex((p) => p.runs.some((r) => r.id === link.run));
  if (pack < 0) return;
  if (pack !== d.review.pack) setPack(d, pack);
  const run = d.packs[pack].runs.find((r) => r.id === link.run)!;
  if (!runsShown([run], d.review.filter, d.review.facts).length) d.review.filter = 'all';
  d.review.cur = run.e;
  curRun(d);
  d.review.detail = true;
  d.review.seek = { n: (d.review.seek?.n ?? 0) + 1, t: link.t ?? 0 };
}

/** What Run's pill says for a moment when a run arrives from the logger. */
export const arrivalText = (run: Pick<ApiRun, 'outcome' | 's'>) =>
  ({
    autonomous_success: 'Logged · success',
    completed_with_help: 'Logged · success, with help',
    failed: isRescued(run) ? 'Logged · failed, rescued' : 'Logged · failed',
    aborted: 'Logged · aborted',
  })[run.outcome];

/** Moves where rescue number `rescue` turns from recovery into correction, kept inside the rescue. */
function moveSplit(run: Run, rescue: number, frame: number) {
  const r = run.review?.rescues[rescue];
  if (r) r.split = Math.min(r.end, Math.max(r.start, Math.round(frame)));
}

/** B6. Puts a failure event of the run on `frame`, kept inside the run, and keeps the events in frame order. */
function moveEvent(run: Run, id: string, frame: number) {
  const event = run.review?.events?.find((x) => x.id === id);
  if (!run.review?.events || !event) return;
  event.frame = failFrame(Math.round(frame), run.n);
  run.review.events = sortEvents(run.review.events);
}

const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

const BY_HAND: LabelMark = { source: 'human', state: 'confirmed' };

/** The actions that edit one run by hand. After any of them the last bulk action is no longer the newest edit of its runs, so its Undo goes. */
const HAND_EDITS: ReadonlySet<Action['type']> = new Set([
  'review/renameEnd', 'review/undo', 'review/redo', 'review/setOutcome', 'review/pickReason', 'review/pickSubtask', 'review/deleteSegment', 'review/addSegment',
  'review/dragEnd', 'review/confirm', 'review/setQuality', 'review/setExcluded', 'review/moveSplit', 'review/addEvent', 'review/moveEvent', 'review/deleteEvent',
]);

export function reducer(state: AppState, action: Action): AppState {
  const next = reduce(state, action);
  return HAND_EDITS.has(action.type) && next.review.lastBulk ? { ...next, review: { ...next.review, lastBulk: null } } : next;
}

function reduce(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'app/init':
      return mut(state, ['run', 'review', 'packs', 'station'], (d) => {
        d.mode = action.search.includes('log') ? 'log' : action.storedMode === 'log' ? 'log' : 'drive';
        d.station.automsg.hidden = true;
        d.packs.forEach((p) => (p.day = dayShown(p, action.today)));
        d.theme = parseTheme(action.storedTheme ?? null);
        openLink(d, parseLink(action.hash));
        if (action.search.includes('edit')) d.review.editing = true;
        if (action.search.includes('detail')) d.review.detail = true;
        d.ready = true;
      });

    case 'route/set': {
      const known = !!action.run && state.packs.some((p) => p.runs.some((r) => r.id === action.run));
      const slices: Slice[] = known ? ['run', 'packs', 'review'] : action.route === 'results' && needsLabels(state, state.results.sel) ? ['run', 'packs'] : ['run'];
      return mut(state, slices, (d) => openLink(d, action));
    }

    case 'theme/set':
      return { ...state, theme: action.theme };

    case 'mode/set':
      return mut(state, ['run', 'station'], (d) => {
        d.mode = action.mode;
        d.station.automsg.hidden = true;
        if (d.run.live.phase !== 'idle') idle(d);
      });

    case 'task/rename':
      return mut(state, ['tasks'], (d) => {
        d.tasks[action.task].name = action.name;
      });

    case 'task/use':
      return mut(state, ['tasks', 'run'], (d) => {
        d.tasks.forEach((t, i) => (t.inUse = i === action.task));
        if (!activeTask(d.tasks).demo) d.run.refOpen = false;
      });

    case 'task/add':
      return mut(state, ['tasks'], (d) => {
        d.tasks.push(newTask());
      });

    case 'subtask/rename': {
      const task = state.tasks[action.task];
      const rename = subtaskRename(task, task.subtasks[action.sub].name, action.name);
      if (!rename) return state;
      const { name, relabel } = rename;
      return mut(state, relabel ? ['tasks', 'packs'] : ['tasks'], (d) => {
        d.tasks[action.task].subtasks[action.sub].name = name;
        if (!relabel) return;
        d.packs.forEach((p) =>
          p.runs.forEach((r) =>
            r.labels?.task.forEach((span) => {
              if (span[0] === relabel.from) span[0] = relabel.to;
            }),
          ),
        );
      });
    }

    case 'subtask/describe':
      return mut(state, ['tasks'], (d) => {
        d.tasks[action.task].subtasks[action.sub].desc = action.desc;
      });

    case 'subtask/add':
      return mut(state, ['tasks', 'station'], (d) => {
        const subs = d.tasks[action.task].subtasks;
        subs.push({ ...NEW_SUBTASK });
        d.station.subSel = { task: action.task, sub: subs.length - 1 };
      });

    case 'subtask/remove':
      return mut(state, ['tasks', 'station'], (d) => {
        const subs = d.tasks[action.task].subtasks;
        if (subs.length > 1) subs.splice(action.sub, 1);
        d.station.subSel = null;
      });

    case 'subtask/select':
      return mut(state, ['station'], (d) => {
        d.station.subSel = { task: action.task, sub: action.sub };
      });

    case 'station/setRobot':
      return mut(state, ['station'], (d) => {
        const { note } = ROBOTS[action.robot];
        d.station.robot = action.robot;
        d.station.hardware.forEach((card, i) => {
          if (card.arm) d.station.hwOpen[i] = false;
        });
        d.station.automsg = { hidden: !note, text: note ? note + ROBOT_NOTE_SUFFIX : '' };
      });

    case 'station/setPolicyHost':
      return mut(state, ['station'], (d) => {
        d.station.policyHost = action.host;
      });

    case 'station/toggleHardware':
      if (state.station.hardware[action.card]?.arm && state.station.robot !== 'so101') return state;
      return mut(state, ['station'], (d) => {
        d.station.hwOpen[action.card] = !d.station.hwOpen[action.card];
      });

    case 'station/autoDetectStart':
      if (state.station.detectN !== null) return state;
      return mut(state, ['station'], (d) => {
        d.station.detectN = AUTO_DETECT_SECONDS;
        d.station.automsg = { hidden: false, text: autoDetectText(AUTO_DETECT_SECONDS) };
      });

    case 'station/autoDetectTick':
      if (state.station.detectN === null) return state;
      return mut(state, ['station'], (d) => {
        const n = d.station.detectN! - 1;
        d.station.automsg.text = autoDetectText(n);
        d.station.detectN = n <= 0 ? null : n;
      });

    case 'station/recordDemoStart':
      if (state.station.rec.some((r) => r.task === action.task)) return state;
      return mut(state, ['station'], (d) => {
        d.station.rec.push({ task: action.task, n: RECORD_DEMO_COUNT });
      });

    case 'station/recordDemoTick': {
      const rec = state.station.rec.find((r) => r.task === action.task);
      if (!rec) return state;
      return mut(state, ['station', 'tasks'], (d) => {
        if (rec.n > 1) {
          d.station.rec.find((r) => r.task === action.task)!.n--;
          return;
        }
        d.station.rec = d.station.rec.filter((r) => r.task !== action.task);
        d.tasks[action.task].demo = DEMO_MEDIA;
      });
    }

    case 'crit/edit':
      return mut(state, ['crit'], (d) => {
        d.crit[action.group][action.row][action.field] = action.text;
      });

    case 'crit/add':
      return mut(state, ['crit'], (d) => {
        d.crit[action.group].push([...NEW_CRIT]);
      });

    case 'planner/askKey':
      return mut(state, ['planner'], (d) => {
        d.planner.keyFor = action.llm;
      });

    case 'planner/saveKey':
      return mut(state, ['planner'], (d) => {
        d.planner.llm[action.llm].connected = true;
        d.planner.keyFor = null;
      });

    case 'planner/importRules':
      return mut(state, ['planner'], (d) => {
        d.planner.rules = 'file';
      });

    case 'planner/regenerate':
      return mut(state, ['planner'], (d) => {
        d.planner.gen = true;
      });

    case 'planner/regenerated':
      return mut(state, ['planner'], (d) => {
        d.planner.gen = false;
        d.planner.rules = 'agent';
      });

    case 'run/setModel':
      return mut(state, ['run'], (d) => {
        d.run.model = action.model;
        if (!subOK(d.run.model, d.packs)) d.run.planner = '';
      });

    case 'run/setPlanner':
      return mut(state, ['run'], (d) => {
        d.run.planner = action.planner;
        keepValidPlanner(d);
      });

    case 'run/setRefOpen':
      if (action.open && !activeTask(state.tasks).demo) return state;
      return mut(state, ['run'], (d) => {
        d.run.refOpen = action.open;
      });

    case 'run/start':
      if (state.run.live.phase !== 'idle') return state;
      return mut(state, ['run'], (d) => {
        d.run.seq++;
        d.run.live = { phase: 'running', id: d.run.seq, driver: 'policy', t: 0, segs: [['b', 0, 0]], len: 1200 };
      });

    case 'run/tick':
      if (state.run.live.phase !== 'running') return state;
      return mut(state, ['run'], (d) => {
        const live = d.run.live;
        if (live.phase !== 'running') return;
        live.t += 3;
        (live.segs.at(-1) as Seg)[2] += 3;
        if (live.t >= live.len) endLive(d);
      });

    case 'run/takeOver':
      if (state.run.live.phase !== 'running') return state;
      return mut(state, ['run'], takeOver);

    case 'run/end':
    case 'run/autoEnd':
      if (state.run.live.phase !== 'running') return state;
      return mut(state, ['run'], endLive);

    case 'run/save':
      if (state.run.live.phase !== 'ended') return state;
      return mut(state, ['run', 'packs', 'review'], (d) => {
        saveRun(d, action.outcome, action.clock);
        idle(d);
      });

    case 'review/setPack':
      return mut(state, ['review', 'packs'], (d) => setPack(d, action.pack));

    case 'review/setFilter':
      return mut(state, ['review'], (d) => {
        d.review.filter = action.filter;
        d.review.sel = [];
        d.review.anchor = null;
      });

    case 'review/select':
      return mut(state, needsLabels(state, state.review.pack) ? ['review', 'packs'] : ['review'], (d) => {
        d.review.cur = action.run;
        curRun(d);
        d.review.detail = true;
        d.review.sel = [];
        d.review.anchor = action.run;
      });

    case 'review/rename':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        const t = action.name.trim();
        run.name = t && t !== 'Run #' + run.e ? t : '';
      });

    case 'review/setOutcome':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        // A press by hand is a person's outcome: confirmed, and autonomous only when nobody helped.
        const four = outcomeFromLook(action.outcome, isRescued(run));
        if (run.outcome !== undefined || outcomeOf(run) !== four) run.outcome = four;
        if (run.review) run.review.outcome = BY_HAND;
        run.o = action.outcome;
        const labels = labelsOf(d, run);
        if (action.outcome === 'f' && labels.fail == null) {
          // The first pass a failed run gets when it is made; a run nobody took over gets a marker to drag, in its middle.
          const first = firstPassFailure(labels.drive, labels.task);
          labels.fail = first?.fail ?? midFrame(run.n);
          if (first) labels.ftype ??= first.ftype;
        }
      });

    case 'review/toggleEdit':
      return mut(state, ['review'], (d) => {
        d.review.editing = !d.review.editing;
      });

    case 'review/toggleInfo':
      return mut(state, ['review'], (d) => {
        d.review.showInfo = !d.review.showInfo;
      });

    case 'review/setDetail':
      return mut(state, ['review'], (d) => {
        d.review.detail = action.detail;
      });

    case 'review/pickReason':
      return mut(state, ['review', 'packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        if (!d.review.ftypes.includes(action.reason)) d.review.ftypes.push(action.reason);
        labelsOf(d, run).ftype = action.reason;
      });

    case 'review/pickSubtask':
      return mut(state, ['tasks', 'packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        // A name typed in the editor becomes a subtask of the task in use.
        if (!subtaskNames(d.tasks).includes(action.name)) activeTask(d.tasks).subtasks.push({ name: action.name, desc: '' });
        labelsOf(d, run).task[action.seg][0] = action.name;
      });

    case 'review/deleteSegment':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        const task = labelsOf(d, run).task;
        if (task.length < 2) return;
        // The deleted segment's time goes to the one before it, or after it for the first one.
        const i = action.seg;
        if (i > 0) task[i - 1][2] = task[i][2];
        else task[1][1] = task[i][1];
        task.splice(i, 1);
      });

    case 'review/addSegment':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        const task = labelsOf(d, run).task;
        const last = task.at(-1);
        if (!last || last[2] - last[1] < 2) return;
        // Split the last segment in half; the new half gets the next unused subtask name.
        const mid = Math.round((last[1] + last[2]) / 2);
        const used = task.map((s) => s[0]);
        const name = subtaskNames(d.tasks).find((x) => !used.includes(x)) ?? 'new subtask';
        task.push([name, mid, last[2]]);
        last[2] = mid;
      });

    case 'review/dragStart': {
      if (!state.review.editing) return state;
      const labels = curRuns(state).find((r) => r.e === state.review.cur)?.labels;
      const drag = action.drag;
      const open = curRuns(state).find((r) => r.e === state.review.cur);
      const from =
        (drag.kind === 'fail'
          ? labels?.fail
          : drag.kind === 'split'
            ? open?.review?.rescues[drag.rescue]?.split
            : drag.kind === 'event'
              ? open?.review?.events?.find((x) => x.id === drag.id)?.frame
              : labels?.[drag.lane][drag.i]?.[1]) ?? null;
      return mut(state, ['review'], (d) => {
        d.review.drag = { ...drag, from };
      });
    }

    case 'review/dragMove': {
      const drag = state.review.drag;
      if (!drag) return state;
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (!run) return;
        const labels = labelsOf(d, run);
        if (drag.kind === 'fail') {
          labels.fail = failFrame(action.frame, run.n);
          return;
        }
        if (drag.kind === 'split') {
          moveSplit(run, drag.rescue, action.frame);
          return;
        }
        if (drag.kind === 'event') {
          moveEvent(run, drag.id, action.frame);
          return;
        }
        const arr = drag.lane === 'drive' ? labels.drive : labels.task;
        const i = drag.i;
        if (!arr[i] || !arr[i - 1]) return;
        const f = Math.min(arr[i][2] - 1, Math.max(arr[i - 1][1] + 1, action.frame));
        arr[i - 1][2] = arr[i][1] = f;
        if (drag.lane === 'drive') run.s = labels.drive.map(([m, a, b]): Seg => [m, a, b - a]);
      });
    }

    case 'review/dragEnd':
      return mut(state, ['review'], (d) => {
        d.review.drag = null;
      });

    case 'review/confirm':
      return mut(state, ['packs'], (d) => {
        const review = curRun(d)?.review;
        if (!review || review.labelled) return;
        const confirmed = (m: LabelMark): LabelMark => ({ ...m, state: 'confirmed' });
        Object.assign(review, { labelled: true, outcome: confirmed(review.outcome), task: review.task.map(confirmed), ...(review.fail ? { fail: confirmed(review.fail) } : {}) });
      });

    case 'review/setQuality':
      return mut(state, ['packs'], (d) => {
        const review = curRun(d)?.review;
        if (review) review.quality = action.quality;
      });

    case 'review/setExcluded':
      return mut(state, ['packs'], (d) => {
        const run = curRuns(d).find((r) => r.e === action.run);
        if (!run?.review) return;
        run.review.excluded = action.excluded;
        // An excluded run is in no pack, whatever was ticked on Train before.
        if (action.excluded) run.tr = false;
      });

    case 'review/moveSplit':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (run) moveSplit(run, action.rescue, action.frame);
      });

    case 'review/addEvent':
      return mut(state, ['packs'], (d) => {
        const review = curRun(d)?.review;
        const run = curRun(d);
        // A run the server has not answered for yet has nowhere to keep an event.
        if (!run || !review || (review.events?.length ?? 0) >= MAX_FAILURE_EVENTS || review.events?.some((x) => x.id === action.id)) return;
        review.events = sortEvents([...(review.events ?? []), { id: action.id, kind: action.kind, frame: failFrame(Math.round(action.frame), run.n) }]);
      });

    case 'review/moveEvent':
      return mut(state, ['packs'], (d) => {
        const run = curRun(d);
        if (run) moveEvent(run, action.id, action.frame);
      });

    case 'review/deleteEvent':
      return mut(state, ['packs'], (d) => {
        const review = curRun(d)?.review;
        if (!review?.events) return;
        const left = review.events.filter((x) => x.id !== action.id);
        if (left.length) review.events = left;
        else delete review.events;
      });

    case 'review/nextUnlabelled': {
      const to = nextUnlabelled(curRuns(state), state.review.cur);
      if (!to) return state;
      return mut(state, ['review', 'packs'], (d) => {
        if (!runsShown([to], d.review.filter, d.review.facts).length) d.review.filter = 'all';
        d.review.cur = to.e;
        curRun(d);
        d.review.detail = true;
        d.review.sel = [];
        d.review.anchor = to.e;
      });
    }

    case 'review/toggleSel':
      return mut(state, ['review'], (d) => {
        d.review.sel = toggle(d.review.sel, action.run).sort((a, b) => a - b);
        d.review.anchor = action.run;
      });

    case 'review/rangeSel':
      return mut(state, ['review'], (d) => {
        const shown = runsShown(curRuns(d), d.review.filter, d.review.facts).map((r) => r.e);
        const from = shown.indexOf(d.review.anchor ?? d.review.cur);
        const to = shown.indexOf(action.run);
        if (to < 0) return;
        const range = shown.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1);
        d.review.sel = [...new Set([...d.review.sel, ...range])].sort((a, b) => a - b);
      });

    case 'review/clearSel':
      return state.review.sel.length ? mut(state, ['review'], (d) => void (d.review.sel = [])) : state;

    case 'train/setBase':
      return mut(state, ['train'], (d) => {
        d.train.base = action.base;
      });

    case 'train/setMethod':
      return mut(state, ['train'], (d) => {
        d.train.method = action.method;
      });

    case 'train/setName':
      return mut(state, ['train'], (d) => {
        d.train.name = action.name;
      });

    case 'train/toggleOpen':
      return mut(state, ['train'], (d) => {
        d.train.open = toggle(d.train.open, action.key);
      });

    case 'train/pickPack':
    case 'train/pickRun':
      return mut(state, action.kind === 'teleop' ? ['train'] : ['packs'], (d) => {
        const row = sourceRows(action.kind, d.packs, d.train.demos)[action.row];
        if (!row) return;
        const runs = action.kind === 'teleop' ? d.train.demos[row.pack].runs : d.packs[row.pack].runs.filter(isRescued);
        runs.forEach((r) => {
          if (action.type === 'train/pickPack' || r.e === action.run) r.tr = action.on;
        });
      });

    case 'train/start': {
      const t = picked('teleop', state.packs, state.train.demos);
      const r = picked('rec', state.packs, state.train.demos);
      if (!(t.eps + r.eps)) return state;
      const mix = recipeCounts(state.packs, state.train.demos);
      return mut(state, ['train', 'packs', 'run', 'results'], (d) => {
        const { models, base, method, demos } = d.train;
        const auto = trainName(models, base, method);
        const name = (d.train.name ?? auto).trim() || auto;
        const sel = pickedSel(d.packs, demos);
        d.packs.push({
          model: name, day: 'Not run yet', runs: [], pending: true, sel,
          base: models[base].name, recipe: recipeName(mix.teleop, mix.rec), data: mixText(mix.teleop, mix.rec),
          method: method === 'lora' ? 'LoRA' : 'Full fine-tune', prompts: promptText(sel, demos, subtaskNames(d.tasks).length),
        });
        d.results.sel = d.packs.length - 1;
        models.unshift({ name, fam: models[base].fam });
        d.train.base = 0;
        d.train.name = null;
        d.train.made = name;
        d.run.models.unshift(name);
      });
    }

    case 'results/select':
      return mut(state, needsLabels(state, action.pack) ? ['results', 'packs'] : ['results'], (d) => {
        d.results.sel = action.pack;
        d.results.detail = true;
        labelPack(d, action.pack);
      });

    case 'results/toggleOpen':
      return mut(state, ['results'], (d) => {
        d.results.open = toggle(d.results.open, action.pack);
      });

    case 'results/toggleReceipt':
      return mut(state, ['results'], (d) => {
        d.results.receiptOpen = !d.results.receiptOpen;
      });

    case 'results/setSameSetup':
      return state.packs[action.pack] && state.packs[action.pack].sameSetup !== action.sameSetup
        ? mut(state, ['packs'], (d) => {
            d.packs[action.pack].sameSetup = action.sameSetup;
          })
        : state;

    case 'results/setDetail':
      return mut(state, ['results'], (d) => {
        d.results.detail = action.detail;
      });

    case 'results/openRun':
      return mut(state, ['review', 'packs', 'run'], (d) => {
        if (action.pack !== d.review.pack) setPack(d, action.pack);
        d.review.cur = action.run;
        curRun(d);
        d.review.detail = true;
        setRoute(d, 'review');
      });

    case 'account/newKey':
      return mut(state, ['account'], (d) => {
        d.account = { ...d.account, key: action.key, note: ACCOUNT.newKeyNote };
      });

    // These change nothing here: the sync layer turns each into a request, and the answer comes back as an action.
    case 'review/renameEnd':
    case 'review/undo':
    case 'review/redo':
    case 'review/bulk':
    case 'review/applyRange':
    case 'review/bulkUndo':
    case 'account/requestKey':
      return state;

    case 'server/runMeta':
      return mut(state, ['packs'], (d) => {
        for (const p of d.packs) {
          const run = p.runs.find((r) => r.id === action.run.id);
          // The labels on the page are already the edit's; only what the server alone decides is taken.
          if (run) Object.assign(run, { outcome: action.run.outcome, review: action.run.review, tr: action.run.tr });
        }
      });

    case 'server/runs':
      return mut(state, ['packs', 'review'], (d) => {
        for (const run of action.runs) {
          for (const p of d.packs) {
            const i = p.runs.findIndex((r) => r.id === run.id);
            if (i >= 0) p.runs[i] = run;
          }
        }
        d.review.lastBulk = action.bulk?.length ? action.bulk : null;
      });

    case 'server/facts':
      return curPack(state)?.id === action.facts.packId && JSON.stringify(state.review.facts) !== JSON.stringify(action.facts)
        ? mut(state, ['review'], (d) => void (d.review.facts = action.facts))
        : state;

    case 'server/agreement':
      return JSON.stringify(state.review.agreement) === JSON.stringify(action.agreement) ? state : mut(state, ['review'], (d) => void (d.review.agreement = action.agreement));

    case 'server/run':
      return mut(state, ['packs', 'review'], (d) => {
        for (const p of d.packs) {
          const i = p.runs.findIndex((r) => r.id === action.run.id);
          if (i >= 0) p.runs[i] = action.run;
        }
        d.review.ftypes = action.ftypes;
        d.review.rev++;
      });

    case 'server/runSaved':
      return mut(state, ['packs'], (d) => {
        const pack = d.packs[action.pack];
        pack.id = action.packId;
        const run = pack.runs.find((r) => r.e === action.e);
        if (!run) return;
        run.id = action.runId;
        if (action.run) Object.assign(run, { outcome: action.run.outcome, review: action.run.review });
      });

    case 'server/watch': {
      const same = action.cursor === state.watch.cursor && JSON.stringify(action.last) === JSON.stringify(state.watch.last);
      if (same && !action.arrivals.length) return state;
      return mut(state, action.arrivals.length ? ['packs', 'review', 'watch'] : ['watch'], (d) => {
        d.watch.cursor = action.cursor;
        d.watch.last = action.last;
        for (const { pack, run } of action.arrivals) {
          let i = d.packs.findIndex((p) => p.id === pack.id);
          if (i < 0) i = d.packs.push({ ...pack, runs: [] }) - 1;
          // The first run of a trained model lands in its "Not run yet" entry, which is a model run of that day from then on.
          else if (d.packs[i].pending && !pack.pending) d.packs[i] = { ...d.packs[i], ...pack, pending: false, runs: d.packs[i].runs };
          const runs = d.packs[i].runs;
          // A run this page already holds, or a run number a run saved here is still waiting on, is left alone.
          if (runs.some((r) => r.id === run.id || r.e === run.e)) continue;
          runs.push(run);
          d.watch.arrived = { n: (d.watch.arrived?.n ?? 0) + 1, text: arrivalText(run) };
          // Run counts the pack open in Review, so on Run the arrival opens its pack.
          if (d.route === 'run' && d.review.pack !== i) {
            d.review.pack = i;
            d.review.filter = 'all';
            d.review.cur = run.e;
          }
        }
      });
    }

    case 'watch/arrivalShown':
      return state.watch.arrived ? mut(state, ['watch'], (d) => void (d.watch.arrived = null)) : state;

    case 'server/trained':
      return mut(state, ['packs'], (d) => {
        const pack = d.packs.find((p) => p.model === action.model && !p.id);
        if (pack) pack.id = action.packId;
      });

    case 'server/catalog':
      return mut(state, ['packs', 'train', 'run', 'results', 'review'], (d) => {
        const baseName = d.train.models[d.train.base]?.name;
        d.train.models = action.models;
        d.train.base = Math.max(0, action.models.findIndex((m) => m.name === baseName));
        d.run.models = action.runModels;
        if (!action.runModels.includes(d.run.model) && d.run.live.phase === 'idle') d.run.model = action.runModels[0] ?? d.run.model;
        const listed = new Set(action.packs.map((p) => p.id));
        const selected = d.packs[d.results.sel]?.id;
        const reviewed = d.packs[d.review.pack]?.id;
        // A Not run yet pack whose job failed is gone on the server; one the server has not answered for yet has no id and stays.
        d.packs = d.packs.filter((p) => !p.pending || !p.id || listed.has(p.id));
        const held = new Set(d.packs.map((p) => p.id));
        for (const pack of action.packs) if (pack.pending && !held.has(pack.id)) d.packs.push(pack);
        const at = (id: string | undefined, fallback: number) => {
          const i = id ? d.packs.findIndex((p) => p.id === id) : -1;
          return i >= 0 ? i : Math.min(fallback, d.packs.length - 1);
        };
        d.results.sel = at(selected, 0);
        d.review.pack = at(reviewed, 0);
      });
  }
}
