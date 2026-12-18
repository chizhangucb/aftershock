import { describe, expect, it } from 'vitest';
import { resultsOrder, trainName } from '../../lib/domain';
import type { Action } from '../../lib/store/actions';
import { reducer } from '../../lib/store/reducer';
import { initialState, parseRoute, type AppState } from '../../lib/store/state';

function deepFreeze<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x);
    Object.values(x).forEach(deepFreeze);
  }
  return x;
}

/** Reduces over frozen states, so a reducer that mutates its input throws. */
const run = (state: AppState, ...actions: Action[]) => actions.reduce((s, a) => reducer(deepFreeze(s), a), state);
const init = (url = '') => {
  const [search, hash = ''] = url.split('#');
  return run(initialState(), { type: 'app/init', search, hash: hash && '#' + hash, storedMode: null, today: '2026-11-10' });
};
const ticks = (n: number): Action[] => Array.from({ length: n }, () => ({ type: 'run/tick' }));
const curRun = (s: AppState) => s.packs[s.review.pack].runs.find((r) => r.e === s.review.cur)!;

describe('routing and flags', () => {
  it('opens Review when there is no hash', () => {
    expect(parseRoute('')).toBe('review');
    expect(init()).toMatchObject({ ready: true, route: 'review', mode: 'drive' });
  });

  it('shows no screen for an unknown hash', () => {
    expect(init('#nowhere').route).toBeNull();
  });

  it('hides every screen until the client has started', () => {
    expect(initialState()).toMatchObject({ ready: false, route: null });
  });

  it('reads ?log, ?edit and ?detail', () => {
    expect(init('?log#station').mode).toBe('log');
    expect(init('?edit').review.editing).toBe(true);
    expect(init('?detail').review.detail).toBe(true);
    expect(init().review).toMatchObject({ editing: false, detail: false, cur: 1, filter: 'all', pack: 0 });
  });

  it('uses the saved mode unless ?log forces Watch', () => {
    const saved = (storedMode: string | null, search = '') => run(initialState(), { type: 'app/init', search, hash: '', storedMode, today: '2026-11-10' }).mode;
    expect(saved('log')).toBe('log');
    expect(saved('drive', '?log')).toBe('log');
    expect(saved(null)).toBe('drive');
  });
});

describe('station', () => {
  it('renames a subtask of the task in use on every labeled run of the open pack', () => {
    const s = run(init(), { type: 'subtask/rename', task: 0, sub: 0, name: ' Approach ' });
    expect(s.tasks[0].subtasks[0].name).toBe('approach');
    expect(s.packs[0].runs[0].labels!.task.map((d) => d[0])).toEqual(['approach', 'grasp', 'lift', 'hold']);
  });

  it('leaves labeled runs alone when the task is not in use', () => {
    const s = run(init(), { type: 'subtask/rename', task: 1, sub: 0, name: 'approach' });
    expect(s.packs[0].runs[0].labels!.task[0][0]).toBe('reach');
  });

  it('keeps at least one subtask', () => {
    const s = run(init(), ...[0, 0, 0, 0].map((sub): Action => ({ type: 'subtask/remove', task: 0, sub })));
    expect(s.tasks[0].subtasks.map((x) => x.name)).toEqual(['hold']);
  });

  it('adds a subtask and opens its description', () => {
    const s = run(init(), { type: 'subtask/add', task: 1 });
    expect(s.tasks[1].subtasks[4]).toEqual({ name: 'new subtask', desc: 'Describe what the arm does in this step.' });
    expect(s.station.subSel).toEqual({ task: 1, sub: 4 });
  });

  it('switches the task in use', () => {
    const s = run(init(), { type: 'run/setRefOpen', open: true }, { type: 'task/use', task: 1 });
    expect(s.tasks.map((t) => t.inUse)).toEqual([false, true]);
    expect(s.run.refOpen).toBe(false);
  });

  it('greys the arms and shows a note for a robot that is not set up', () => {
    const s = run(init(), { type: 'station/toggleHardware', card: 0 }, { type: 'station/setRobot', robot: 'koch' }, { type: 'station/toggleHardware', card: 1 }, { type: 'station/toggleHardware', card: 2 });
    expect(s.station.automsg).toEqual({ hidden: false, text: 'Supported by LeRobot, not tested on a station yet. Plug it in and pick Auto setup.' });
    expect(s.station.hwOpen).toEqual([false, false, true, false, false]);
  });

  it('counts auto detect down from 6', () => {
    const tick: Action = { type: 'station/autoDetectTick' };
    const started = run(init(), { type: 'station/autoDetectStart' });
    expect(started.station).toMatchObject({ detectN: 6, automsg: { hidden: false, text: 'Move the leader arm by hand now · 6' } });
    expect(run(started, tick, tick, tick, tick, tick).station.automsg.text).toBe('Move the leader arm by hand now · 1');
    expect(run(started, tick, tick, tick, tick, tick, tick).station).toMatchObject({ detectN: null, automsg: { hidden: false, text: 'Set up. Found 2 arms and 3 cameras.' } });
  });

  it('attaches a demo after the 3, 2, 1 countdown', () => {
    const tick: Action = { type: 'station/recordDemoTick', task: 1 };
    const started = run(init(), { type: 'station/recordDemoStart', task: 1 });
    expect(started.station.rec).toEqual([{ task: 1, n: 3 }]);
    expect(run(started, tick, tick).station.rec).toEqual([{ task: 1, n: 1 }]);
    const done = run(started, tick, tick, tick);
    expect(done.station.rec).toEqual([]);
    expect(done.tasks[1].demo).toBe('img/demo_t0');
  });

  it('hides the note line when the mode changes', () => {
    const s = run(init(), { type: 'station/setRobot', robot: 'piper' }, { type: 'mode/set', mode: 'log' });
    expect(s.mode).toBe('log');
    expect(s.station.automsg.hidden).toBe(true);
  });
});

describe('live run in Drive mode', () => {
  const driving = run(init('#run'), { type: 'run/start' }, ...ticks(10));

  it('starts with the policy driving and counts 3 frames a tick', () => {
    expect(driving.run.live).toMatchObject({ phase: 'running', driver: 'policy', t: 30, segs: [['b', 0, 30]], len: 1200 });
  });

  it('toggles between human and policy on Take over', () => {
    const human = run(driving, { type: 'run/takeOver' }, ...ticks(5));
    expect(human.run.live).toMatchObject({ driver: 'human', t: 45, segs: [['b', 0, 30], ['e', 30, 15]] });
    expect(human.run.takeovers).toBe(1);
    expect(run(human, { type: 'run/takeOver' }).run.live).toMatchObject({ driver: 'policy', segs: [['b', 0, 30], ['e', 30, 15], ['b', 45, 0]] });
  });

  it('ends by itself after 1200 frames and waits for the outcome', () => {
    const s = run(driving, ...ticks(390));
    expect(s.run.live).toMatchObject({ phase: 'ended', t: 1200 });
  });

  it('saves a failed rescue into the open pack when it ran the same model', () => {
    const s = run(driving, { type: 'run/takeOver' }, ...ticks(5), { type: 'run/autoEnd' }, { type: 'run/save', outcome: 'f', clock: '12:00' });
    expect(s.run.live).toEqual({ phase: 'idle' });
    expect(s.packs[0].runs.length).toBe(41);
    expect(s.packs[0].runs[40]).toMatchObject({ e: 40, o: 'f', n: 45, t: '12:00', s: [['b', 0, 30], ['e', 30, 15]], tr: false });
    expect(s.packs[0].runs[40].labels).toMatchObject({ drive: [['b', 0, 30], ['e', 30, 45]], fail: 1, ftype: "Can't reach" });
    expect(s.review).toMatchObject({ pack: 0, cur: 1 });
  });

  it('puts a run with a planner into a new pack for today and opens it in Review', () => {
    const s = run(init('#run'), { type: 'run/setPlanner', planner: 'Rules' }, { type: 'run/start' }, ...ticks(3), { type: 'run/end' }, { type: 'run/save', outcome: 's', clock: '12:01' });
    expect(s.packs.length).toBe(5);
    expect(s.packs[4]).toMatchObject({ model: 'pi0.5 LoRA v2', planner: 'Rules', day: 'Today', ex: false, pending: false, base: 'pi0.5', recipe: 'Teleop' });
    expect(s.packs[4].runs.map((r) => [r.e, r.o, r.n])).toEqual([[0, 's', 9]]);
    expect(s.review).toMatchObject({ pack: 4, cur: 0, filter: 'all' });
  });

  it('ignores Success and Fail while the run is still going', () => {
    expect(run(driving, { type: 'run/save', outcome: 's', clock: '12:00' })).toBe(driving);
  });

  it('stops the run when the screen is left', () => {
    expect(run(driving, { type: 'route/set', route: 'review' }).run.live).toEqual({ phase: 'idle' });
  });

  it('clears the planner for a model trained without subtask prompts', () => {
    const s = run(init('#run'), { type: 'run/setPlanner', planner: 'Rules' }, { type: 'run/setModel', model: 'smolvla_100' });
    expect(s.run).toMatchObject({ model: 'smolvla_100', planner: '' });
    expect(run(s, { type: 'run/setPlanner', planner: 'Rules' }).run.planner).toBe('');
  });

  it('refuses a planner that still needs a key', () => {
    const s = init('#run');
    expect(run(s, { type: 'run/setPlanner', planner: 'Claude Haiku' }).run.planner).toBe('');
    expect(run(s, { type: 'planner/askKey', llm: 1 }, { type: 'planner/saveKey', llm: 1, key: 'k' }, { type: 'run/setPlanner', planner: 'Claude Haiku' }).run.planner).toBe('Claude Haiku');
  });
});

describe('Watch mode', () => {
  it('starts no run on its own and has nothing to save', () => {
    const waiting = init('?log#run');
    expect(waiting.run.live).toEqual({ phase: 'idle' });
    expect(run(waiting, ...ticks(150), { type: 'run/autoEnd' }, { type: 'run/save', outcome: 's', clock: '12:02' }).packs).toBe(waiting.packs);
  });

  it('drops a Drive run in flight when the mode changes', () => {
    const running = run(init('#run'), { type: 'run/start' }, ...ticks(10));
    expect(running.run.live.phase).toBe('running');
    expect(run(running, { type: 'mode/set', mode: 'log' }).run.live).toEqual({ phase: 'idle' });
  });
});

describe('review', () => {
  it('opens the first failed run of a pack', () => {
    const s = run(init(), { type: 'review/setFilter', filter: 'failed' }, { type: 'review/setPack', pack: 1 });
    expect(s.review).toMatchObject({ pack: 1, cur: 8, filter: 'all' });
    expect(curRun(s).labels).toMatchObject({ fail: 449, ftype: 'Grasp slip' });
  });

  it('puts the failure marker mid-run when a clean run is marked failed', () => {
    const s = run(init(), { type: 'review/select', run: 0 }, { type: 'review/setOutcome', outcome: 'f' });
    expect(curRun(s)).toMatchObject({ e: 0, o: 'f', labels: { fail: 169 } });
    expect(s.review.detail).toBe(true);
  });

  it('puts the first-pass marker and reason on a run with a takeover when it is marked failed', () => {
    const helped = run(init('#run'), { type: 'run/start' }, ...ticks(100), { type: 'run/takeOver' }, ...ticks(10), { type: 'run/end' }, { type: 'run/save', outcome: 's', clock: '12:02' });
    const saved = helped.packs[helped.review.pack].runs.at(-1)!;
    expect(saved).toMatchObject({ o: 's', s: [['b', 0, 300], ['e', 300, 30]] });
    expect([saved.labels!.fail, saved.labels!.ftype]).toEqual([undefined, undefined]);
    const failed = run(helped, { type: 'review/select', run: saved.e }, { type: 'review/setOutcome', outcome: 'f' });
    expect(curRun(failed)).toMatchObject({ o: 'f', labels: { fail: 260, ftype: 'Dropped after lift' } });
  });

  it('renames a run and clears the name when it is the default again', () => {
    const named = run(init(), { type: 'review/rename', name: ' slipped late ' });
    expect(curRun(named).name).toBe('slipped late');
    expect(curRun(run(named, { type: 'review/rename', name: 'Run #1' })).name).toBe('');
  });

  it('gives a deleted segment to its neighbour', () => {
    const s = init();
    expect(curRun(run(s, { type: 'review/deleteSegment', seg: 0 })).labels!.task).toEqual([['grasp', 0, 288], ['lift', 288, 452], ['hold', 452, 685]]);
    expect(curRun(run(s, { type: 'review/deleteSegment', seg: 2 })).labels!.task).toEqual([['reach', 0, 151], ['grasp', 151, 452], ['hold', 452, 685]]);
  });

  it('splits the last segment in half', () => {
    const s = run(init(), { type: 'review/addSegment' });
    expect(curRun(s).labels!.task.slice(3)).toEqual([['hold', 452, 569], ['new subtask', 569, 685]]);
  });

  it('drags a drive boundary only while editing, clamped inside its neighbours', () => {
    const drag: Action = { type: 'review/dragStart', drag: { kind: 'boundary', lane: 'drive', i: 1 } };
    expect(run(init(), drag).review.drag).toBeNull();
    const s = run(init('?edit'), drag, { type: 'review/dragMove', frame: 500 });
    expect(curRun(s)).toMatchObject({ s: [['b', 0, 500], ['e', 500, 185]], labels: { drive: [['b', 0, 500], ['e', 500, 685]] } });
    expect(curRun(run(s, { type: 'review/dragMove', frame: 9999 })).labels!.drive).toEqual([['b', 0, 684], ['e', 684, 685]]);
    expect(run(s, { type: 'review/dragEnd' }, { type: 'review/dragMove', frame: 10 })).toMatchObject({ review: { drag: null } });
  });

  it('drags the failure marker', () => {
    const s = run(init('?edit'), { type: 'review/dragStart', drag: { kind: 'fail' } }, { type: 'review/dragMove', frame: 9999 });
    expect(curRun(s).labels!.fail).toBe(684);
  });

  it('adds a new reason and a new subtask name to the lists they came from', () => {
    const s = run(init(), { type: 'review/pickReason', reason: 'Knocked over' }, { type: 'review/pickSubtask', seg: 3, name: 'retreat' });
    expect(s.review.ftypes).toEqual(['Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach", 'Knocked over']);
    expect(curRun(s).labels).toMatchObject({ ftype: 'Knocked over', task: [['reach', 0, 151], ['grasp', 151, 288], ['lift', 288, 452], ['retreat', 452, 685]] });
    expect(s.tasks[0].subtasks.map((x) => x.name)).toEqual(['reach', 'grasp', 'lift', 'hold', 'retreat']);
  });
});

describe('train and results', () => {
  const trained = run(init('#train'), { type: 'train/start' });

  it('adds the trained model to Run and a pending pack to Results', () => {
    expect(trained.train.made).toBe('pi0.5 LoRA v3');
    expect(trained.run.models).toEqual(['pi0.5 LoRA v3', 'pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100']);
    expect(trained.packs[4]).toMatchObject({
      model: 'pi0.5 LoRA v3', day: 'Not run yet', pending: true, runs: [], base: 'pi0.5 LoRA v2',
      recipe: 'Teleop + DAgger', data: '20 teleop + 9 rescues', method: 'LoRA', prompts: 'Task + 4 subtasks',
    });
    expect(trained.packs[4].sel!.map((x) => [x.k, x.pack, x.runs.length])).toEqual([['teleop', 0, 20], ['rec', 0, 9]]);
    expect(trained.results.sel).toBe(4);
    expect(resultsOrder(trained.packs)).toEqual([4, 0, 1, 2, 3]);
    expect(trainName(trained.train.models, trained.train.base, trained.train.method)).toBe('pi0.5 LoRA v4');
  });

  it('the first run a runner sends for a trained model turns its Not run yet entry into a model run', () => {
    const filed = run(trained, { type: 'server/trained', model: 'pi0.5 LoRA v3', packId: 'pack-new' });
    const arrived = run(filed, {
      type: 'server/watch', cursor: 1, last: null,
      arrivals: [{
        pack: { id: 'pack-new', model: 'pi0.5 LoRA v3', day: 'Today', date: '2026-11-10', base: 'pi0.5 LoRA v2', recipe: 'Teleop + DAgger', method: 'LoRA', sel: [], data: '', prompts: '' },
        run: { id: 'run-1', outcome: 'autonomous_success', e: 0, o: 's', n: 90, t: '10:00', s: [['b', 0, 90]], tr: false },
      }],
    });
    expect(arrived.packs[4]).toMatchObject({ id: 'pack-new', model: 'pi0.5 LoRA v3', day: 'Today', pending: false });
    expect(arrived.packs[4].runs.map((r) => r.e)).toEqual([0]);
    expect(arrived.packs).toHaveLength(5);
  });

  it('a job that failed takes its model and its Not run yet entry away, and queueing it again brings them back', () => {
    const filed = run(trained, { type: 'server/trained', model: 'pi0.5 LoRA v3', packId: 'pack-new' });
    const before = filed.packs.slice(0, 4).map((p, i) => ({ ...p, id: `pack-${i}`, runs: [] }));
    const seededModels = filed.train.models.slice(1);
    const gone = run(filed, { type: 'server/catalog', models: seededModels, runModels: filed.run.models.slice(1), packs: before as never });
    expect(gone.packs.map((p) => p.model)).not.toContain('pi0.5 LoRA v3');
    expect(gone.train.models.map((m) => m.name)).not.toContain('pi0.5 LoRA v3');
    expect(gone.run.models).toEqual(['pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100']);
    expect(gone.results.sel).toBeLessThan(gone.packs.length);
    const back = run(gone, { type: 'server/catalog', models: filed.train.models, runModels: filed.run.models, packs: [...before, { ...filed.packs[4], id: 'pack-new' }] as never });
    expect(back.packs.at(-1)).toMatchObject({ id: 'pack-new', model: 'pi0.5 LoRA v3', pending: true });
    expect(back.run.models[0]).toBe('pi0.5 LoRA v3');
  });

  it('uses a typed model name once, then suggests names again', () => {
    const s = run(init('#train'), { type: 'train/setName', name: ' tube-picker ' }, { type: 'train/start' });
    expect(s.packs[4].model).toBe('tube-picker');
    expect(s.train.name).toBeNull();
  });

  it('does nothing when no data is picked', () => {
    const none = run(init('#train'), { type: 'train/pickPack', kind: 'teleop', row: 0, on: false }, { type: 'train/pickPack', kind: 'rec', row: 0, on: false });
    expect(run(none, { type: 'train/start' })).toBe(none);
  });

  it('picks single episodes and whole packs', () => {
    const s = run(init('#train'), { type: 'train/pickRun', kind: 'teleop', row: 0, run: 0, on: false }, { type: 'train/pickPack', kind: 'rec', row: 3, on: true });
    expect(s.train.demos[0].runs.filter((r) => r.tr).length).toBe(19);
    expect(s.packs[3].runs.filter((r) => r.tr).map((r) => r.e)).toEqual([2, 4, 5, 12, 15, 18]);
  });

  it("files the trained model's first run into its pending pack", () => {
    const s = run(trained, { type: 'route/set', route: 'run' }, { type: 'run/setModel', model: 'pi0.5 LoRA v3' }, { type: 'run/start' }, ...ticks(4), { type: 'run/end' }, { type: 'run/save', outcome: 's', clock: '12:04' });
    expect(s.packs.length).toBe(5);
    expect(s.packs[4]).toMatchObject({ pending: false, day: 'Today' });
    expect(s.packs[4].runs.map((r) => [r.e, r.o, r.n])).toEqual([[0, 's', 12]]);
  });

  it('opens a Results run in Review', () => {
    const s = run(init('#results'), { type: 'results/select', pack: 1 }, { type: 'results/openRun', pack: 1, run: 3 });
    expect(s.route).toBe('review');
    expect(s.review).toMatchObject({ pack: 1, cur: 3, detail: true, filter: 'all' });
    expect(s.results).toMatchObject({ sel: 1, detail: true });
    expect(curRun(s).labels!.task.length).toBe(4);
  });
});

describe('account', () => {
  it('replaces the key and says it is shown once', () => {
    expect(init('#account').account).toEqual({ company: 'Chad Tube Pick', key: 'aftr_••••••••3f9c', note: 'shown once' });
    expect(run(init('#account'), { type: 'account/newKey', key: 'aftr_abc123' }).account).toEqual({ company: 'Chad Tube Pick', key: 'aftr_abc123', note: 'copy it now, it is shown once' });
  });
});
