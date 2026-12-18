import { isRescued, sourceRows, type DataKind, type Outcome, type Run, type Seg, type TrainMethod, type WireSetup } from '../domain';
import { outcomeFromLook, type ApiPack, type ApiRun } from '../contract';
import type { BulkEdit, ReviewEdit, StationAction } from '../server/contract';
import type { Action, ActionType } from './actions';
import type { AppState } from './state';
import type { Store } from './store';

/** A run by where it sits in the store. Its row id is read when the request is sent: a run saved a moment ago gets its id from the answer to the request ahead. */
interface RunRef {
  pack: number;
  e: number;
}

/** One request to the data API that a store action asks for. */
export type Call =
  | { to: 'station'; action: StationAction; merge?: string }
  | { to: 'edit'; run: RunRef; edit: ReviewEdit }
  | { to: 'undo'; run: RunRef }
  // One run of a bulk action being undone. Its answer replaces the run without starting the stage over.
  | { to: 'undoOne'; id: string }
  | { to: 'bulk'; ids: string[]; edit: BulkEdit }
  | { to: 'applyRange'; source: RunRef; from: number; to_: number; apply: { type: 'boundaries' } | { type: 'relabel'; index: number; label: string } }
  | { to: 'redo'; run: RunRef }
  | { to: 'saveRun'; run: RunRef; currentPack: number; body: { model: string; planner: string; outcome: Outcome; frames: number; segs: Seg[]; clock: string } }
  | { to: 'selection'; kind: DataKind; pack: number; run?: number; on: boolean }
  | { to: 'trainJob'; model: string; body: { base: string; method: TrainMethod; name?: string } & Partial<WireSetup> }
  | { to: 'packSetup'; pack: number; sameSetup: boolean }
  | { to: 'apiKey' };

type Build<T extends ActionType> = (action: Extract<Action, { type: T }>, prev: AppState, next: AppState) => Call | Call[] | null;

const openRun = (s: AppState) => s.packs[s.review.pack]?.runs.find((r) => r.e === s.review.cur);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A Station or Run setup action the server takes as it is, once the reducer has applied it. */
const station = <T extends StationAction['type'] & ActionType>(merge?: (action: Extract<Action, { type: T }>) => string): Build<T> =>
  (action, prev, next) => {
    const sent = action as StationAction;
    return prev === next ? null : { to: 'station', action: sent, ...(merge ? { merge: `${sent.type}:${merge(action)}` } : {}) };
  };

/** A Review edit of the open run. An action that left the run as it was sends nothing, so undo never steps over an edit that did nothing. */
const edit = <T extends ActionType>(make: (action: Extract<Action, { type: T }>, run: Run) => ReviewEdit): Build<T> =>
  (action, prev, next) => {
    const run = openRun(next);
    return !run || same(openRun(prev), run) ? null : { to: 'edit', run: { pack: next.review.pack, e: run.e }, edit: make(action, run) };
  };

/** The finished live run, which the reducer has just filed into the pack now open in Review. */
function savedRun(outcome: Outcome, clock: string, prev: AppState, next: AppState): Call | null {
  const live = prev.run.live;
  if (live.phase !== 'ended' || prev === next) return null;
  const pack = next.review.pack;
  return {
    to: 'saveRun',
    run: { pack, e: next.packs[pack].runs.at(-1)!.e },
    currentPack: prev.review.pack,
    body: { model: prev.run.model, planner: prev.run.planner, outcome, frames: live.t, segs: live.segs.filter((s) => s[2]), clock },
  };
}

const selection = (action: Extract<Action, { type: 'train/pickPack' | 'train/pickRun' }>, prev: AppState): Call | null => {
  const row = sourceRows(action.kind, prev.packs, prev.train.demos)[action.row];
  return row ? { to: 'selection', kind: action.kind, pack: row.pack, on: action.on, ...(action.type === 'train/pickRun' ? { run: action.run } : {}) } : null;
};

/**
 * Every store action that changes what the database holds, and the request it becomes.
 * An action that is not here lives only in the page.
 */
export const PERSIST: { [T in ActionType]?: Build<T> } = {
  'task/rename': station((a) => `${a.task}`),
  'task/use': station(),
  'task/add': station(),
  // Every keystroke of a subtask name is sent: each one renames run labels by the name before it, so skipping one changes the result.
  'subtask/rename': station(),
  'subtask/describe': station((a) => `${a.task}:${a.sub}`),
  'subtask/add': station(),
  'subtask/remove': station(),
  'station/setRobot': station(),
  'station/setPolicyHost': station(),
  'crit/edit': station((a) => `${a.group}:${a.row}:${a.field}`),
  'crit/add': station(),
  'planner/saveKey': station(),
  'planner/importRules': station(),
  'planner/regenerated': station(),
  'station/recordDemoTick': (action, prev, next) => {
    const demo = next.tasks[action.task].demo;
    return demo === prev.tasks[action.task].demo ? null : { to: 'station', action: { type: 'task/setDemo', task: action.task, demo } };
  },

  'review/renameEnd': (action, _prev, next) => {
    const run = openRun(next);
    const name = run?.name ?? '';
    return !run || name === action.from ? null : { to: 'edit', run: { pack: next.review.pack, e: run.e }, edit: { type: 'rename', name } };
  },
  'review/setOutcome': edit((a, run) => ({ type: 'set_outcome', outcome: outcomeFromLook(a.outcome, isRescued(run)) })),
  'review/pickReason': edit((a) => ({ type: 'set_failure_reason', reason: a.reason })),
  'review/pickSubtask': edit((a) => ({ type: 'relabel_subtask_segment', index: a.seg, label: a.name })),
  'review/deleteSegment': edit((a) => ({ type: 'delete_subtask_segment', index: a.seg })),
  'review/addSegment': edit(() => ({ type: 'add_subtask_segment' })),
  // A drag is one edit, sent when the pointer lets go; the moves before it only change the page.
  'review/dragEnd': (_action, prev, next) => {
    const drag = prev.review.drag;
    const run = openRun(next);
    if (!drag || !run?.labels) return null;
    const frame =
      drag.kind === 'fail'
        ? run.labels.fail
        : drag.kind === 'split'
          ? run.review?.rescues[drag.rescue]?.split
          : drag.kind === 'event'
            ? run.review?.events?.find((x) => x.id === drag.id)?.frame
            : run.labels[drag.lane][drag.i]?.[1];
    if (frame == null || frame === drag.from) return null;
    const moved: ReviewEdit =
      drag.kind === 'fail'
        ? { type: 'move_failure', frame }
        : drag.kind === 'split'
          ? { type: 'move_split', rescue: drag.rescue, frame }
          : drag.kind === 'event'
            ? { type: 'move_failure_event', eventId: drag.id, frame }
            : { type: 'move_boundary', lane: drag.lane === 'drive' ? 'drive' : 'subtask', index: drag.i, frame };
    return { to: 'edit', run: { pack: next.review.pack, e: run.e }, edit: moved };
  },
  'review/confirm': edit(() => ({ type: 'confirm_labels' })),
  'review/setQuality': edit((a) => ({ type: 'set_quality', quality: a.quality })),
  'review/setExcluded': (action, prev, next) => {
    const run = next.packs[next.review.pack]?.runs.find((r) => r.e === action.run);
    const before = prev.packs[prev.review.pack]?.runs.find((r) => r.e === action.run);
    return !run || same(before, run) ? null : { to: 'edit', run: { pack: next.review.pack, e: run.e }, edit: { type: 'set_excluded', excluded: action.excluded } };
  },
  'review/moveSplit': edit((a, run) => ({ type: 'move_split', rescue: a.rescue, frame: run.review?.rescues[a.rescue]?.split ?? a.frame })),
  'review/addEvent': edit((a, run) => ({ type: 'add_failure_event', eventId: a.id, kind: a.kind, frame: run.review?.events?.find((x) => x.id === a.id)?.frame ?? a.frame })),
  'review/moveEvent': edit((a, run) => ({ type: 'move_failure_event', eventId: a.id, frame: run.review?.events?.find((x) => x.id === a.id)?.frame ?? a.frame })),
  'review/deleteEvent': edit((a) => ({ type: 'delete_failure_event', eventId: a.id })),
  'review/bulk': (action, prev) => {
    const runs = prev.packs[prev.review.pack]?.runs ?? [];
    const ids = prev.review.sel.flatMap((e) => runs.find((r) => r.e === e)?.id ?? []);
    return ids.length ? { to: 'bulk', ids, edit: action.edit } : null;
  },
  'review/applyRange': (action, prev) => {
    const run = openRun(prev);
    const sel = prev.review.sel;
    if (!run || !sel.length) return null;
    const label = action.apply.type === 'relabel' ? run.labels?.task[action.apply.index]?.[0] : undefined;
    if (action.apply.type === 'relabel' && !label) return null;
    const apply = action.apply.type === 'relabel' ? { ...action.apply, label: label! } : action.apply;
    return { to: 'applyRange', source: { pack: prev.review.pack, e: run.e }, from: Math.min(...sel), to_: Math.max(...sel), apply };
  },
  'review/bulkUndo': (_action, prev) => (prev.review.lastBulk ?? []).map((id): Call => ({ to: 'undoOne', id })),
  'review/undo': (_action, prev) => {
    const run = openRun(prev);
    return run ? { to: 'undo', run: { pack: prev.review.pack, e: run.e } } : null;
  },
  'review/redo': (_action, prev) => {
    const run = openRun(prev);
    return run ? { to: 'redo', run: { pack: prev.review.pack, e: run.e } } : null;
  },

  'run/save': (action, prev, next) => savedRun(action.outcome, action.clock, prev, next),

  'train/pickPack': selection,
  'train/pickRun': selection,
  'train/start': (action, prev, next) =>
    prev === next || !next.train.made
      ? null
      : { to: 'trainJob', model: next.train.made, body: { base: prev.train.models[prev.train.base].name, method: prev.train.method, ...(prev.train.name === null ? {} : { name: prev.train.name }), ...action.setup } },

  'results/setSameSetup': (action, prev, next) => (prev === next ? null : { to: 'packSetup', pack: action.pack, sameSetup: action.sameSetup }),

  'account/requestKey': () => ({ to: 'apiKey' }),
};

export function callsFor(action: Action, prev: AppState, next: AppState): Call[] {
  const build = PERSIST[action.type] as Build<ActionType> | undefined;
  const made = build ? build(action, prev, next) : null;
  return made === null ? [] : Array.isArray(made) ? made : [made];
}

/** The one request of an action that makes at most one. */
export const callFor = (action: Action, prev: AppState, next: AppState): Call | null => callsFor(action, prev, next)[0] ?? null;

interface Request {
  path: string;
  body: object;
}

interface Route<C extends Call> {
  /** Null when a row the call points at has no id, which means the store and the database have drifted apart. */
  request(call: C, state: AppState, today: string): Request | null;
  /** The action that brings the server's ids and values into the store. Throws when the answer is not what the store already shows. */
  answer?(call: C, body: never): Action | null;
  /** The answer only matters while no later request waits: a later one's answer is newer. */
  latestOnly?: true;
  /** Statuses that mean "nothing to do" for this route, not a failure. */
  quiet?: number[];
  /** The server does not recognize a repeat of this request, so it is never sent a second time. */
  once?: true;
}

const runId = (state: AppState, ref: RunRef) => state.packs[ref.pack]?.runs.find((r) => r.e === ref.e)?.id;

const ROUTES: { [K in Call['to']]: Route<Extract<Call, { to: K }>> } = {
  station: { request: (call) => ({ path: '/api/station/actions', body: { action: call.action } }) },
  edit: {
    request: (call, state) => {
      const id = runId(state, call.run);
      return id ? { path: `/api/runs/${id}/edits`, body: { edit: call.edit } } : null;
    },
    answer: (_call, body: { run: ApiRun }) => ({ type: 'server/runMeta', run: body.run }),
    latestOnly: true,
  },
  undoOne: {
    request: (call) => ({ path: `/api/runs/${call.id}/undo`, body: {} }),
    answer: (_call, body: { run: ApiRun }) => ({ type: 'server/runs', runs: [body.run] }),
    quiet: [409],
  },
  bulk: {
    request: (call) => ({ path: '/api/review/bulk', body: { runIds: call.ids, edit: call.edit } }),
    answer: (_call, body: { changed: string[]; runs: { run: ApiRun }[] }) => ({ type: 'server/runs', runs: body.runs.map((r) => r.run), bulk: body.changed }),
  },
  applyRange: {
    request: (call, state) => {
      const sourceRunId = runId(state, call.source);
      return sourceRunId ? { path: '/api/review/apply-range', body: { sourceRunId, from: call.from, to: call.to_, apply: call.apply } } : null;
    },
    answer: (_call, body: { changed: string[]; runs: { run: ApiRun }[] }) => ({ type: 'server/runs', runs: body.runs.map((r) => r.run), bulk: body.changed }),
  },
  undo: {
    request: (call, state) => {
      const id = runId(state, call.run);
      return id ? { path: `/api/runs/${id}/undo`, body: {} } : null;
    },
    answer: (_call, body: { run: ApiRun; ftypes: string[] }) => ({ type: 'server/run', run: body.run, ftypes: body.ftypes }),
    // 409: the run has no edit left to undo.
    quiet: [409],
  },
  redo: {
    request: (call, state) => {
      const id = runId(state, call.run);
      return id ? { path: `/api/runs/${id}/redo`, body: {} } : null;
    },
    answer: (_call, body: { run: ApiRun; ftypes: string[] }) => ({ type: 'server/run', run: body.run, ftypes: body.ftypes }),
    // 409: the run has no undone edit to bring back.
    quiet: [409],
  },
  saveRun: {
    request: (call, state, today) => {
      const currentPackId = state.packs[call.currentPack]?.id;
      return { path: '/api/runs', body: { ...call.body, date: today, ...(currentPackId ? { currentPackId } : {}) } };
    },
    answer: (call, body: { pack: number; run: ApiRun; state: { packs: ApiPack[] } }) => {
      if (body.pack !== call.run.pack || body.run.e !== call.run.e) throw new Error('the server filed the run somewhere else');
      return { type: 'server/runSaved', ...call.run, packId: body.state.packs[body.pack].id, runId: body.run.id, run: body.run };
    },
  },
  selection: {
    request: (call, state) => {
      const source = (call.kind === 'teleop' ? state.train.demos : state.packs)[call.pack]?.id;
      return source ? { path: '/api/train/selection', body: { kind: call.kind, source, on: call.on, ...(call.run === undefined ? {} : { run: call.run }) } } : null;
    },
  },
  trainJob: {
    request: (call, _state, today) => ({ path: `/api/train/jobs?today=${today}`, body: call.body }),
    answer: (call, body: { job: { model: string }; state: { packs: ApiPack[] } }) => {
      const pack = body.state.packs.find((p) => p.model === call.model && p.pending);
      if (body.job.model !== call.model || !pack) throw new Error('the server named the model differently');
      return { type: 'server/trained', model: call.model, packId: pack.id };
    },
  },
  packSetup: {
    request: (call, state) => {
      const id = state.packs[call.pack]?.id;
      return id ? { path: `/api/packs/${id}/setup`, body: { sameSetup: call.sameSetup } } : null;
    },
  },
  apiKey: {
    request: () => ({ path: '/api/account/api-key', body: {} }),
    answer: (_call, body: { key: string }) => ({ type: 'account/newKey', key: body.key }),
    once: true,
  },
};

export interface SyncIo {
  /** POSTs JSON so that the request outlives the page. Rejects when the server cannot be reached. */
  post(path: string, body: object): Promise<{ status: number; body: unknown }>;
  newId(): string;
  /** The viewer's local day, "2026-10-26". */
  today(): string;
  /** Resolves `ms` later. */
  wait(ms: number): Promise<void>;
  /** Registers what to run when the page is about to go away: a reload, a closed tab, a navigation. */
  onLeave(flush: () => void): void;
  /** The server refused a request, so the page shows what the database does not hold: load it again from the database. */
  fail(): void;
  /** True while a request waits for its answer, false once everything is saved. */
  saving(busy: boolean): void;
  /** False when a request got no answer and is being tried again, true once the server answers. */
  reach?(answering: boolean): void;
}

/** The route that applies a list of requests in order, for the ones a leaving page has no time to send one by one. */
export const BATCH_PATH = '/api/batch';

/** Waits between tries while the server cannot be reached; the last one repeats. */
export const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];
// A proxy or the app answering for a server or database that is down. The change was not refused, so it is sent again.
const UNREACHABLE = [502, 503, 504];

interface Queued {
  call: Call;
  /** Made when the action happened, so the request means the same change however many times it is sent. */
  id: string;
}

/**
 * Sends the request of each persisted action, one at a time and in order, so the server sees the same history the store went through.
 * The reducer has already applied the action; an answer only brings ids and server-made values back.
 * A request the server cannot be reached for is tried again until it answers; only an answer that refuses the change reloads the page.
 */
export function createSync(store: Pick<Store, 'getState' | 'dispatch'>, io: SyncIo) {
  /** The first one is on its way while `sending`. */
  const queue: Queued[] = [];
  let sending = false;

  function requestOf({ call, id }: Queued): Request | null {
    const request = (ROUTES[call.to] as Route<Call>).request(call, store.getState(), io.today());
    return request && { path: request.path, body: { id, ...request.body } };
  }

  async function send(queued: Queued): Promise<boolean> {
    const route = ROUTES[queued.call.to] as Route<Call>;
    const request = requestOf(queued);
    if (!request) return false;
    for (let tries = 0; ; tries++) {
      const response = await io.post(request.path, request.body).catch(() => null);
      if (!response || UNREACHABLE.includes(response.status)) {
        io.reach?.(false);
        await io.wait(RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]);
        continue;
      }
      io.reach?.(true);
      if (route.quiet?.includes(response.status)) return true;
      if (response.status >= 400) return false;
      const action = route.latestOnly && queue.length > 1 ? null : route.answer?.(queued.call, response.body as never);
      if (action) store.dispatch(action);
      return true;
    }
  }

  async function drain() {
    sending = true;
    while (queue.length) {
      const ok = await send(queue[0]).catch(() => false);
      if (!ok) {
        queue.length = 0;
        sending = false;
        return io.fail();
      }
      queue.shift();
    }
    sending = false;
    io.saving(false);
  }

  // A leaving page cannot wait for answers, so everything still queued goes in one request that outlives it.
  // The one on its way goes along under its own id: the server applies whichever copy arrives first and keeps the order.
  io.onLeave(() => {
    const requests: Request[] = [];
    for (const queued of queue) {
      // A new API key cannot be asked for twice, and a run saved a moment ago has no id to edit it by yet.
      if (ROUTES[queued.call.to].once) break;
      // An edit with no run id yet is skipped; later changes still go out.
      const request = requestOf(queued);
      if (request) requests.push(request);
    }
    if (requests.length > 1) void io.post(BATCH_PATH, { requests }).catch(() => {});
  });

  return function onAction(action: Action, prev: AppState, next: AppState) {
    const calls = callsFor(action, prev, next);
    if (!calls.length) return;
    for (const call of calls) {
      const last = queue.length > (sending ? 1 : 0) ? queue.at(-1) : undefined;
      // Typing sends one action per keystroke; while the earlier one still waits, the newer text replaces it.
      if (last?.call.to === 'station' && call.to === 'station' && call.merge && last.call.merge === call.merge) last.call = call;
      else queue.push({ call, id: io.newId() });
    }
    io.saving(true);
    if (!sending) void drain();
  };
}
