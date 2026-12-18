import { describe, expect, it } from 'vitest';
import { barSegs, countText, liveClock, pillOf, runnerSubtaskPill, subtaskPill } from '../../components/screens/run/live';
import { stationDoing, type Run } from '../../lib/domain';
import type { LiveRun } from '../../lib/store/state';

const idle: LiveRun = { phase: 'idle' };
const policy: LiveRun = { phase: 'running', id: 1, driver: 'policy', t: 120, segs: [['b', 0, 120]], len: 1200 };
const human: LiveRun = { phase: 'running', id: 1, driver: 'human', t: 150, segs: [['b', 0, 120], ['e', 120, 30]], len: 1200 };
const waitingForMark: LiveRun = { phase: 'ended', id: 1, t: 150, segs: [['b', 0, 120], ['e', 120, 30]], len: 1200 };
const runs = [{ o: 's' }, { o: 'f' }, { o: 's' }] as Run[];
const SUBTASKS = ['reach', 'grasp', 'lift', 'hold'];

describe('overlay pill', () => {
  it('reads Ready in Drive and Waiting for a run in Watch before a run', () => {
    expect(pillOf(idle, false)).toEqual({ className: 'pill', text: 'Ready' });
    expect(pillOf(idle, true)).toEqual({ className: 'pill', text: 'Waiting for a run' });
  });

  it('names who drives', () => {
    expect(pillOf(policy, false)).toEqual({ className: 'pill b', text: 'Policy' });
    expect(pillOf(human, false)).toEqual({ className: 'pill e', text: 'Human' });
  });

  it('keeps the last driver while a run waits to be marked', () => {
    expect(pillOf(waitingForMark, false)).toEqual({ className: 'pill e', text: 'Human' });
  });

  it('shows the line of a run the logger just sent in Watch', () => {
    expect(pillOf(idle, true, 'Logged · failed, rescued')).toEqual({ className: 'pill', text: 'Logged · failed, rescued' });
  });
});

describe('counter', () => {
  it('counts successes of the open pack when idle', () => {
    expect(countText(idle, false, runs, 'pi0.5 LoRA v2', '')).toBe('2/3 done');
    expect(countText(idle, true, runs, 'pi0.5 LoRA v2', '')).toBe('3 runs logged');
  });

  it('names the next run and what runs it', () => {
    expect(countText(policy, false, runs, 'pi0.5 LoRA v2', '')).toBe('Run 4 · pi0.5 LoRA v2');
    expect(countText(waitingForMark, false, runs, 'pi0.5 LoRA v2', 'Rules')).toBe('Run 4 · pi0.5 LoRA v2 + Rules');
  });
});

describe('clock', () => {
  it('shows minutes and seconds at 30 frames a second', () => {
    expect(liveClock(idle)).toBe('0:00');
    expect(liveClock(policy)).toBe('0:04');
    expect(liveClock({ ...policy, t: 1200 })).toBe('0:40');
    expect(liveClock({ ...policy, t: 1950 })).toBe('1:05');
  });
});

describe('subtask pill', () => {
  it('is absent without a planner, before a run and before the first tick', () => {
    expect(subtaskPill(policy, '', SUBTASKS)).toBeNull();
    expect(subtaskPill(idle, 'Rules', SUBTASKS)).toBeNull();
    expect(subtaskPill({ ...policy, t: 0 }, 'Rules', SUBTASKS)).toBeNull();
  });

  it('walks the subtasks over the length of the run and stops at the last one', () => {
    const at = (t: number) => subtaskPill({ ...policy, t }, 'Rules', SUBTASKS);
    expect(at(3)).toEqual({ index: 0, name: 'reach', planner: 'Rules' });
    expect(at(261)).toEqual({ index: 1, name: 'grasp', planner: 'Rules' });
    expect(at(522)).toEqual({ index: 2, name: 'lift', planner: 'Rules' });
    expect(at(1200)).toEqual({ index: 3, name: 'hold', planner: 'Rules' });
  });

  it('stays after the run ended', () => {
    expect(subtaskPill({ ...waitingForMark, len: 450, t: 300 }, 'Rules', SUBTASKS)).toEqual({ index: 3, name: 'hold', planner: 'Rules' });
  });
});

describe('subtask pill of a runner', () => {
  const episode = { id: null, t_frames: 40, driver: 'policy' as const, task: 'Pick', source_ref: null, corrections: [] };

  it('shows the name the policy gives, and the planner beside it when one is chosen', () => {
    const status = { state: 'running' as const, episode: { ...episode, subtask: { index: 6, name: 'dust top shelf' } } };
    expect(runnerSubtaskPill(status, '', SUBTASKS)).toEqual({ index: 6, name: 'dust top shelf', planner: '' });
    expect(runnerSubtaskPill(status, 'Rules', SUBTASKS)).toEqual({ index: 6, name: 'dust top shelf', planner: 'Rules' });
  });

  it('names a bare index by its place in the task, also while a person drives', () => {
    expect(runnerSubtaskPill({ state: 'human', episode: { ...episode, subtask: { index: 2, name: null } } }, '', SUBTASKS)).toEqual({ index: 2, name: 'lift', planner: '' });
  });

  it('is absent when the policy says no subtask, says a place the task does not have, or no episode is open', () => {
    expect(runnerSubtaskPill({ state: 'running', episode }, 'Rules', SUBTASKS)).toBeNull();
    expect(runnerSubtaskPill({ state: 'running', episode: { ...episode, subtask: null } }, 'Rules', SUBTASKS)).toBeNull();
    expect(runnerSubtaskPill({ state: 'running', episode: { ...episode, subtask: { index: 7, name: null } } }, 'Rules', SUBTASKS)).toBeNull();
    expect(runnerSubtaskPill({ state: 'ended', episode: { ...episode, subtask: { index: 1, name: null } } }, 'Rules', SUBTASKS)).toBeNull();
    expect(runnerSubtaskPill({ state: 'idle' }, 'Rules', SUBTASKS)).toBeNull();
  });
});

describe('live bar', () => {
  it('is empty before a run', () => {
    expect(barSegs(idle)).toEqual([]);
  });

  it('scales segments to 900 frames until the run is longer', () => {
    expect(barSegs({ ...human, t: 180, segs: [['b', 0, 90], ['e', 90, 90]] })).toEqual([
      { driver: 'b', width: '10%' },
      { driver: 'e', width: '10%' },
    ]);
    expect(barSegs({ ...policy, t: 1200, segs: [['b', 0, 1200]] })).toEqual([{ driver: 'b', width: '100%' }]);
  });
});

describe('what the station list says a station is doing', () => {
  it('reads idle with nothing open and "run in progress" for an open episode whose logger does not say who drives', () => {
    expect(stationDoing({ arm: 'idle', state: 'idle', driver: null })).toBe('idle');
    expect(stationDoing({ arm: 'idle', state: 'recording', driver: null })).toBe('run in progress');
  });

  it('names who drives the episode a logger has open, in the words of an arm a Run screen reports', () => {
    expect(stationDoing({ arm: 'idle', state: 'recording', driver: 'policy' })).toBe('policy running');
    expect(stationDoing({ arm: 'idle', state: 'recording', driver: 'human' })).toBe('human driving');
  });

  it('lets the report of a Run screen win over the logger', () => {
    expect(stationDoing({ arm: 'needs_help', state: 'recording', driver: 'policy' })).toBe('needs help');
  });
});
