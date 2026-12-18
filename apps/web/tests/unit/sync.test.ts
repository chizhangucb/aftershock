import { describe, expect, it } from 'vitest';
import type { Action } from '../../lib/store/actions';
import { reducer } from '../../lib/store/reducer';
import { initialState, type AppState } from '../../lib/store/state';
import { createStore } from '../../lib/store/store';
import { callFor, createSync, type SyncIo } from '../../lib/store/sync';

const TODAY = '2026-11-10';
const init = (hash = '#review?edit') => reducer(initialState(), { type: 'app/init', search: '?edit', hash: hash.split('?')[0], storedMode: null, today: TODAY });

/** The call an action asks for, with the state after it. */
function after(state: AppState, action: Action) {
  const next = reducer(state, action);
  return { next, call: callFor(action, state, next) };
}
const run = (state: AppState, ...actions: Action[]) => actions.reduce(reducer, state);

describe('which request an action becomes', () => {
  it('sends Station and Run setup actions as they are', () => {
    const s = init();
    expect(after(s, { type: 'task/use', task: 1 }).call).toEqual({ to: 'station', action: { type: 'task/use', task: 1 } });
    expect(after(s, { type: 'task/rename', task: 0, name: 'Pick the tube' }).call).toEqual({
      to: 'station', action: { type: 'task/rename', task: 0, name: 'Pick the tube' }, merge: 'task/rename:0',
    });
    expect(after(s, { type: 'crit/edit', group: 'cok', row: 1, field: 1, text: 'Up 4 cm.' }).call).toMatchObject({ to: 'station', merge: 'crit/edit:cok:1:1' });
    expect(after(s, { type: 'planner/saveKey', llm: 1, key: 'sk-test' }).call).toEqual({ to: 'station', action: { type: 'planner/saveKey', llm: 1, key: 'sk-test' } });
  });

  it('keeps a planner key out of the store', () => {
    expect(JSON.stringify(reducer(init(), { type: 'planner/saveKey', llm: 1, key: 'sk-test' }))).not.toContain('sk-test');
  });

  it('sends nothing for an action that only changes the page, or that the reducer refused', () => {
    const s = init();
    expect(after(s, { type: 'review/toggleInfo' }).call).toBeNull();
    expect(after(s, { type: 'subtask/select', task: 0, sub: 1 }).call).toBeNull();
    expect(after(s, { type: 'subtask/rename', task: 0, sub: 0, name: '  ' }).call).toBeNull();
    expect(after(s, { type: 'train/start' }).call).not.toBeNull();
    const nothingPicked = run(s, { type: 'train/pickPack', kind: 'teleop', row: 0, on: false }, { type: 'train/pickPack', kind: 'rec', row: 0, on: false });
    expect(after(nothingPicked, { type: 'train/start' }).call).toBeNull();
  });

  it('sends the demo clip once, when the countdown attaches it', () => {
    let s = reducer(init(), { type: 'station/recordDemoStart', task: 1 });
    const calls = [];
    for (let i = 0; i < 3; i++) {
      const step = after(s, { type: 'station/recordDemoTick', task: 1 });
      calls.push(step.call);
      s = step.next;
    }
    expect(calls).toEqual([null, null, { to: 'station', action: { type: 'task/setDemo', task: 1, demo: 'img/demo_t0' } }]);
  });

  it('maps Success on a rescued run to completed with help, and Fail to failed', () => {
    const s = init();
    expect(after(s, { type: 'review/setOutcome', outcome: 's' }).call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'set_outcome', outcome: 'completed_with_help' } });
    expect(after(s, { type: 'review/setOutcome', outcome: 'f' }).call).toBeNull();
    const clean = reducer(s, { type: 'review/select', run: 0 });
    expect(after(clean, { type: 'review/setOutcome', outcome: 'f' }).call).toEqual({ to: 'edit', run: { pack: 0, e: 0 }, edit: { type: 'set_outcome', outcome: 'failed' } });
  });

  it('sends a drag once, on letting go, with the frame it ended on', () => {
    let s = reducer(init(), { type: 'review/dragStart', drag: { kind: 'boundary', lane: 'task', i: 2 } });
    expect(s.review.drag).toEqual({ kind: 'boundary', lane: 'task', i: 2, from: 288 });
    for (const frame of [300, 310, 320]) {
      const step = after(s, { type: 'review/dragMove', frame });
      expect(step.call).toBeNull();
      s = step.next;
    }
    expect(after(s, { type: 'review/dragEnd' }).call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'move_boundary', lane: 'subtask', index: 2, frame: 320 } });
  });

  it('sends nothing for a drag that ends where it began', () => {
    const s = run(init(), { type: 'review/dragStart', drag: { kind: 'fail' } }, { type: 'review/dragMove', frame: 100 }, { type: 'review/dragMove', frame: 388 });
    expect(s.review.drag).toEqual({ kind: 'fail', from: 388 });
    expect(after(s, { type: 'review/dragEnd' }).call).toBeNull();
  });

  describe('failure events (SPEC B6)', () => {
    /** The open run as the server gives it: with the Review pro state that holds its events. */
    const loaded = () => {
      const s = structuredClone(init());
      s.packs[0].runs.find((r) => r.e === s.review.cur)!.review = { labelled: true, outcome: { source: 'human', state: 'confirmed' }, task: [], detector: null, quality: null, excluded: false, rescues: [] };
      return s;
    };
    const events = (s: AppState) => s.packs[0].runs.find((r) => r.e === s.review.cur)!.review!.events;

    it('places events at the frame asked for, kept inside the run and in frame order, and sends each with the id the page made', () => {
      const first = after(loaded(), { type: 'review/addEvent', id: 'b', kind: 'collision', frame: 300 });
      expect(first.call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'add_failure_event', eventId: 'b', kind: 'collision', frame: 300 } });
      const second = after(first.next, { type: 'review/addEvent', id: 'a', kind: 'drop', frame: 120 });
      const third = after(second.next, { type: 'review/addEvent', id: 'c', kind: 'wrong_grasp', frame: 99999 });
      expect(third.call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'add_failure_event', eventId: 'c', kind: 'wrong_grasp', frame: 684 } });
      expect(events(third.next)).toEqual([{ id: 'a', kind: 'drop', frame: 120 }, { id: 'b', kind: 'collision', frame: 300 }, { id: 'c', kind: 'wrong_grasp', frame: 684 }]);
      // The same id again places nothing and sends nothing.
      expect(after(third.next, { type: 'review/addEvent', id: 'a', kind: 'drop', frame: 5 }).call).toBeNull();
    });

    it('moves an event with the keys as one edit each, and a drag as one edit on letting go', () => {
      let s = run(loaded(), { type: 'review/addEvent', id: 'a', kind: 'drop', frame: 120 }, { type: 'review/addEvent', id: 'b', kind: 'collision', frame: 300 });
      const keyed = after(s, { type: 'review/moveEvent', id: 'a', frame: 150 });
      expect(keyed.call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'move_failure_event', eventId: 'a', frame: 150 } });
      expect(after(keyed.next, { type: 'review/moveEvent', id: 'a', frame: 150 }).call).toBeNull();

      s = reducer(keyed.next, { type: 'review/dragStart', drag: { kind: 'event', id: 'a' } });
      expect(s.review.drag).toEqual({ kind: 'event', id: 'a', from: 150 });
      for (const frame of [200, 320, 400]) {
        const step = after(s, { type: 'review/dragMove', frame });
        expect(step.call).toBeNull();
        s = step.next;
      }
      // Dragged past the other event, the two change places in the list and keep their ids.
      expect(events(s)).toEqual([{ id: 'b', kind: 'collision', frame: 300 }, { id: 'a', kind: 'drop', frame: 400 }]);
      expect(after(s, { type: 'review/dragEnd' }).call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'move_failure_event', eventId: 'a', frame: 400 } });

      const back = run(s, { type: 'review/dragEnd' }, { type: 'review/dragStart', drag: { kind: 'event', id: 'b' } }, { type: 'review/dragMove', frame: 10 }, { type: 'review/dragMove', frame: 300 });
      expect(after(back, { type: 'review/dragEnd' }).call).toBeNull();
    });

    it('deletes an event by its id, and a run left with none has no event list', () => {
      const s = run(loaded(), { type: 'review/addEvent', id: 'a', kind: 'drop', frame: 120 });
      const gone = after(s, { type: 'review/deleteEvent', id: 'a' });
      expect(gone.call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'delete_failure_event', eventId: 'a' } });
      expect(events(gone.next)).toBeUndefined();
      expect(after(gone.next, { type: 'review/deleteEvent', id: 'a' }).call).toBeNull();
    });

    it('a run the server has not answered for yet takes no event', () => {
      expect(after(init(), { type: 'review/addEvent', id: 'a', kind: 'drop', frame: 120 }).call).toBeNull();
    });
  });

  it('sends a rename once typing is over, and only when the name changed', () => {
    const typed = run(init(), { type: 'review/rename', name: 'c' }, { type: 'review/rename', name: 'cap slip' });
    expect(callFor({ type: 'review/rename', name: 'cap slip' }, typed, typed)).toBeNull();
    expect(after(typed, { type: 'review/renameEnd', from: '' }).call).toEqual({ to: 'edit', run: { pack: 0, e: 1 }, edit: { type: 'rename', name: 'cap slip' } });
    expect(after(typed, { type: 'review/renameEnd', from: 'cap slip' }).call).toBeNull();
  });

  it('files a finished run with the model, planner, outcome and segments that ran', () => {
    let s = run(init('#run'), { type: 'run/start' });
    for (let i = 0; i < 10; i++) s = reducer(s, { type: 'run/tick' });
    s = run(s, { type: 'run/takeOver' }, { type: 'run/tick' }, { type: 'run/end' });
    expect(after(s, { type: 'run/save', outcome: 'f', clock: '15:00' }).call).toEqual({
      to: 'saveRun',
      run: { pack: 0, e: 40 },
      currentPack: 0,
      body: { model: 'pi0.5 LoRA v2', planner: '', outcome: 'f', frames: 33, segs: [['b', 0, 30], ['e', 30, 3]], clock: '15:00' },
    });
  });

  it('asks for a training job under the name the store gave the model', () => {
    const { call, next } = after(init('#train'), { type: 'train/start' });
    expect(next.train.made).toBe('pi0.5 LoRA v3');
    expect(call).toEqual({ to: 'trainJob', model: 'pi0.5 LoRA v3', body: { base: 'pi0.5 LoRA v2', method: 'lora' } });
  });
});

describe('the store', () => {
  it('renames a subtask on the labeled runs of every pack', () => {
    const labeled = run(init(), ...[1, 2, 3, 0].map((pack): Action => ({ type: 'review/setPack', pack })));
    const s = reducer(labeled, { type: 'subtask/rename', task: 0, sub: 1, name: 'Pinch' });
    expect(s.packs.map((p) => p.runs[0].labels?.task[1][0])).toEqual(['pinch', 'pinch', 'pinch', 'pinch']);
  });

  it('leaves run labels alone when the renamed subtask belongs to a task that is not in use', () => {
    const s = run(init(), { type: 'task/use', task: 1 }, { type: 'subtask/rename', task: 0, sub: 0, name: 'approach' }, { type: 'subtask/rename', task: 1, sub: 1, name: 'clamp' });
    expect(s.packs[0].runs[1].labels?.task.map((span) => span[0])).toEqual(['reach', 'clamp', 'lift', 'hold']);
  });

  it("carries another subtask's labels along when a typed name passes through its name", () => {
    const typed = ['r', 're', 'rea', 'reac', 'reach', 'reachy'].map((name): Action => ({ type: 'subtask/rename', task: 0, sub: 1, name }));
    expect(run(init(), ...typed).packs[0].runs[1].labels?.task.map((span) => span[0])).toEqual(['reachy', 'reachy', 'lift', 'hold']);
  });

  it('starts from what the database holds: its newest model, and the first failed run of the first pack', () => {
    const seed = initialState();
    seed.packs[0].runs[1].o = 's';
    const s = initialState({
      tasks: seed.tasks, station: { ...seed.station, name: 'bench-07', robot: 'koch', policyHost: 'api', hardware: seed.station.hardware.slice(0, 2) }, crit: seed.crit, planner: { llm: seed.planner.llm, rules: 'file' },
      run: { models: ['pi0.5 LoRA v3', ...seed.run.models] }, packs: seed.packs, review: { ftypes: ['Jam'] }, train: seed.train, account: { company: 'Tube Works', key: 'aftr_••••••••abcd', note: 'shown once' },
    });
    expect(s.run.model).toBe('pi0.5 LoRA v3');
    expect(s.review).toMatchObject({ pack: 0, cur: 10, ftypes: ['Jam'] });
    expect(s.station).toMatchObject({ name: 'bench-07', robot: 'koch', policyHost: 'api', subSel: null, hwOpen: [false, false] });
    expect(s.account.company).toBe('Tube Works');
    expect(s.planner).toEqual({ llm: seed.planner.llm, rules: 'file', keyFor: null, gen: false });
    expect(s.account.key).toBe('aftr_••••••••abcd');
  });

  it('reads "Today" on a pack that ran on the viewer\'s day and keeps every other date', () => {
    const state = initialState();
    state.packs[1].date = TODAY;
    state.packs[2].date = '2026-10-25';
    const s = reducer(state, { type: 'app/init', search: '', hash: '', storedMode: null, today: TODAY });
    expect(s.packs.map((p) => p.day)).toEqual(['Oct 26', 'Today', 'Oct 25', 'Oct 24']);
  });
});

type Sent = { path: string; body: Record<string, unknown> };

/** A store wired to a server that answers from `answers`, in order, and records what it was sent. */
function wired(answers: ({ status: number; body: unknown } | 'offline')[], initial = init()) {
  const sent: Sent[] = [];
  const log: string[] = [];
  const waits: number[] = [];
  const reached: boolean[] = [];
  let leave = () => {};
  let n = 0;
  const io: SyncIo = {
    async post(path, body) {
      sent.push({ path, body: body as Record<string, unknown> });
      const answer = answers.shift() ?? { status: 200, body: {} };
      if (answer === 'offline') throw new Error('offline');
      return answer;
    },
    newId: () => `id-${++n}`,
    today: () => TODAY,
    wait: async (ms) => void waits.push(ms),
    onLeave: (flush) => void (leave = flush),
    fail: () => log.push('fail'),
    saving: (busy) => log.push(busy ? 'saving' : 'saved'),
    reach: (answering) => reached.push(answering),
  };
  const store = createStore(initial, (action, prev, next) => sync(action, prev, next));
  const sync = createSync(store, io);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { store, sent, log, waits, reached, settled, leave: () => leave() };
}

describe('sending', () => {
  it('sends one request at a time, in order, each with its own id', async () => {
    const { store, sent, log, settled } = wired([]);
    store.dispatch({ type: 'task/use', task: 1 });
    store.dispatch({ type: 'crit/add', group: 'cok' });
    expect(sent).toHaveLength(1);
    await settled();
    expect(sent).toEqual([
      { path: '/api/station/actions', body: { id: 'id-1', action: { type: 'task/use', task: 1 } } },
      { path: '/api/station/actions', body: { id: 'id-2', action: { type: 'crit/add', group: 'cok' } } },
    ]);
    expect(log.at(0)).toBe('saving');
    expect(log.at(-1)).toBe('saved');
  });

  it('replaces a waiting keystroke with the newer text of the same field', async () => {
    const { store, sent, settled } = wired([]);
    for (const name of ['P', 'Pi', 'Pic', 'Pick']) store.dispatch({ type: 'task/rename', task: 0, name });
    store.dispatch({ type: 'task/rename', task: 1, name: 'Rack' });
    await settled();
    expect(sent.map((x) => (x.body.action as { name: string }).name)).toEqual(['P', 'Pick', 'Rack']);
  });

  it('takes the id of a run just saved from the answer, and edits that run by it', async () => {
    const { store, sent, settled } = wired([{ status: 201, body: { pack: 0, run: { id: 'run-40', e: 40 }, state: { packs: [{ id: 'pack-0' }] } } }]);
    store.dispatch({ type: 'route/set', route: 'run' });
    store.dispatch({ type: 'run/start' });
    store.dispatch({ type: 'run/tick' });
    store.dispatch({ type: 'run/end' });
    store.dispatch({ type: 'run/save', outcome: 's', clock: '15:00' });
    store.dispatch({ type: 'review/select', run: 40 });
    store.dispatch({ type: 'review/setOutcome', outcome: 'f' });
    await settled();
    expect(sent.map((x) => x.path)).toEqual(['/api/runs', '/api/runs/run-40/edits']);
    expect(sent[0].body).toMatchObject({ id: 'id-1', date: TODAY, frames: 3, clock: '15:00' });
    expect(store.getState().packs[0].runs[40].id).toBe('run-40');
  });

  it('applies the run an undo answers with, and takes "nothing to undo" as no change', async () => {
    const state = init();
    state.packs[0].runs[1].id = 'run-1';
    const restored = { ...state.packs[0].runs[1], name: 'before' };
    const { store, sent, log, settled } = wired([{ status: 200, body: { run: restored, ftypes: ['Grasp slip', 'Jam'] } }, { status: 409, body: { error: 'conflict' } }], state);
    store.dispatch({ type: 'review/undo' });
    store.dispatch({ type: 'review/undo' });
    await settled();
    expect(sent.map((x) => x.path)).toEqual(['/api/runs/run-1/undo', '/api/runs/run-1/undo']);
    expect(store.getState().packs[0].runs[1].name).toBe('before');
    expect(store.getState().review.ftypes).toEqual(['Grasp slip', 'Jam']);
    expect(log).not.toContain('fail');
  });

  it('sends every keystroke of a subtask name, because each renames labels by the name before it', async () => {
    const { store, sent, settled } = wired([]);
    for (const name of ['r', 're', 'rea']) store.dispatch({ type: 'subtask/rename', task: 0, sub: 1, name });
    await settled();
    expect(sent.map((x) => (x.body.action as { name: string }).name)).toEqual(['r', 're', 'rea']);
  });

  it('keeps sending a request the server cannot be reached for, under the same id and waiting longer each time, and never reloads', async () => {
    const { store, sent, log, waits, reached, settled } = wired(['offline', { status: 503, body: { error: 'database_down' } }, 'offline', { status: 200, body: {} }]);
    store.dispatch({ type: 'task/add' });
    store.dispatch({ type: 'task/use', task: 1 });
    await settled();
    expect(sent.map((x) => x.body.id)).toEqual(['id-1', 'id-1', 'id-1', 'id-1', 'id-2']);
    expect(waits).toEqual([500, 1000, 2000]);
    // Each try without an answer says the server is not answering; each answer says it is again.
    expect(reached).toEqual([false, false, false, true, true]);
    expect(log).not.toContain('fail');
    expect(log.at(-1)).toBe('saved');
  });

  it('hands a leaving page\'s whole queue to the batch route in order, the request on its way included under its own id', async () => {
    const { store, sent, leave, settled } = wired([]);
    store.dispatch({ type: 'task/add' });
    store.dispatch({ type: 'crit/add', group: 'cok' });
    store.dispatch({ type: 'task/use', task: 1 });
    leave();
    expect(sent.map((x) => x.path)).toEqual(['/api/station/actions', '/api/batch']);
    expect(sent[1].body).toEqual({
      requests: [
        { path: '/api/station/actions', body: { id: 'id-1', action: { type: 'task/add' } } },
        { path: '/api/station/actions', body: { id: 'id-2', action: { type: 'crit/add', group: 'cok' } } },
        { path: '/api/station/actions', body: { id: 'id-3', action: { type: 'task/use', task: 1 } } },
      ],
    });
    // A page that did not go away after all sends them again under the same ids, which the server ignores.
    await settled();
    expect(sent.slice(2).map((x) => x.body.id)).toEqual(['id-2', 'id-3']);
  });

  it('sends no batch for a leaving page with nothing queued behind the request on its way, and none past a new API key', async () => {
    const { store, sent, leave } = wired([]);
    store.dispatch({ type: 'task/add' });
    leave();
    store.dispatch({ type: 'account/requestKey' });
    store.dispatch({ type: 'task/use', task: 1 });
    leave();
    expect(sent.map((x) => x.path)).toEqual(['/api/station/actions']);
  });

  it('gives up on a refused request: drops what waits behind it and asks for the page to load again', async () => {
    const { store, sent, log, settled } = wired([{ status: 422, body: { error: 'cannot_apply' } }]);
    store.dispatch({ type: 'task/add' });
    store.dispatch({ type: 'task/use', task: 1 });
    await settled();
    expect(sent).toHaveLength(1);
    expect(log.filter((x) => x === 'fail')).toEqual(['fail']);
    expect(log).not.toContain('saved');
  });

  it('gives up when a run to edit has no id', async () => {
    const { store, sent, log, settled } = wired([]);
    store.dispatch({ type: 'review/setOutcome', outcome: 's' });
    await settled();
    expect(sent).toEqual([]);
    expect(log).toContain('fail');
  });
});
