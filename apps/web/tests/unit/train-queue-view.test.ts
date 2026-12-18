import { describe, expect, it } from 'vitest';
import type { ApiRunner, ApiTrainJob } from '../../lib/contract';
import {
  durationText, estimateLines, estimateSummary, jobCard, lossPath, phaseOf, recipeCounts, runnerCommand, seedDemos, seedPacks, stepsText, wireSetup, DEFAULT_SETUP,
} from '../../lib/domain';
import type { Estimates } from '../../lib/server/train/contract';
import { keptFrames } from '../../lib/server/train/kept-frames';

const NOW = Date.parse('2026-11-13T10:00:00Z');
const runner = (secondsAgo: number): ApiRunner => ({ id: 'r1', name: 'lab-gpu', host: 'gpu-box', gpus: [], backends: ['lerobot'], version: '0.1.0', lastSeenAt: new Date(NOW - secondsAgo * 1000).toISOString() });
const job = (over: Partial<ApiTrainJob> = {}): ApiTrainJob => ({
  id: 'j1', model: 'pick r1', base: 'SmolVLA', method: 'full', state: 'queued', steps: 60, recipe: 'Teleop', data: '10 teleop', prompts: '', createdAt: '2026-11-13T09:00:00Z', sources: [],
  backend: 'lerobot', batchSize: 4, holdoutFraction: 0.1, options: { trim_before_takeover_s: 0.5, rescue_weight: 2, include_recovery: false, exclude_flagged_corrections: true }, estimates: null,
  leased: false, leaseExpiresAt: null, requeued: 0, runner: null, cancelRequested: false, cancelled: false, blockedReason: null,
  progress: { step: null, totalSteps: 60, loss: null, etaS: null, dataset: null }, checkpoint: null, valActionError: null, failureReason: null, secondsPerStep: null, startedAt: null, finishedAt: null,
  lineage: { round: 2, demoPacks: [{ id: 'd', name: 'lerobot/svla_so101_pickplace', episodes: 10 }], recoveryPacks: [{ id: 'p', model: 'pick r0', planner: 'Rules', day: '2026-11-12', runs: 3 }] },
  ...over,
});
const held = { runner: { id: 'r1', name: 'lab-gpu', host: 'gpu-box' } };

describe('the card of a training job', () => {
  it('names each state the queue can be in', () => {
    const phases: [Partial<ApiTrainJob>, ApiRunner[], string][] = [
      [{}, [], 'waiting'],
      [{}, [runner(10)], 'queued'],
      [{}, [runner(46)], 'waiting'],
      [{ blockedReason: 'None of the picked runs has stored files.' }, [runner(1)], 'blocked'],
      [{ leased: true, ...held }, [runner(1)], 'claimed'],
      [{ state: 'preparing', leased: true }, [runner(1)], 'preparing'],
      [{ state: 'training', leased: true }, [runner(1)], 'training'],
      [{ state: 'training', leased: true, cancelRequested: true }, [runner(1)], 'cancelling'],
      [{ state: 'done' }, [], 'done'],
      [{ state: 'failed', cancelled: true }, [], 'cancelled'],
      [{ state: 'failed' }, [], 'failed'],
    ];
    expect(phases.map(([over, runners]) => jobCard(job(over), runners, NOW, 'https://a.example').phase)).toEqual(phases.map((p) => p[2]));
    expect(phaseOf(job(), 0)).toBe('waiting');
    expect(jobCard(null, [], NOW, 'https://a.example')).toMatchObject({ phase: 'sending', pill: 'Sending', canCancel: false });
  });

  it('waiting for a runner gives the command, and a connected runner is named', () => {
    expect(jobCard(job(), [], NOW, 'https://a.example')).toMatchObject({
      pill: 'Waiting for a runner', canCancel: true, command: 'AFTERSHOCK_URL=https://a.example AFTERSHOCK_API_KEY=<your API key> aftershock-runner train',
      lines: ['No runner is connected. Start one on the machine that will train, with the API key from My account:'],
    });
    expect(runnerCommand('http://127.0.0.1:3000')).toBe('AFTERSHOCK_URL=http://127.0.0.1:3000 AFTERSHOCK_API_KEY=<your API key> aftershock-runner train');
    expect(jobCard(job(), [runner(3)], NOW, '').lines[0]).toBe('Runner "lab-gpu" on gpu-box is connected and takes the job the next time it asks, within 5 seconds, unless it is busy with another job.');
  });

  it('training shows the step, the loss, the time left and how far it is', () => {
    const card = jobCard(job({ state: 'training', leased: true, ...held, progress: { step: 20, totalSteps: 60, loss: 0.6234, etaS: 115, dataset: { episodes: 9, frames: 2700, heldout_episodes: 1, heldout_frames: 300, excluded_runs: 2 } } }), [], NOW, '');
    expect(card.lines).toEqual([
      'Step 20 of 60 · loss 0.623 · about 2 min left',
      'Runner "lab-gpu" on gpu-box is training.',
      'Training data: 9 episodes, 2,700 frames. Held out for validation: 1 episode, 300 frames. 2 runs excluded in Review were left out.',
    ]);
    expect(card.progress).toBeCloseTo(1 / 3);
    expect(jobCard(job({ state: 'training', leased: true }), [], NOW, '').lines[0]).toBe('Step 0 of 60 · no time left to give yet');
  });

  it('done says where the checkpoint is, what the validation number is and what built the model', () => {
    const card = jobCard(job({ state: 'done', valActionError: 7.6528, checkpoint: { uri: '/home/lab/ckpt', sizeBytes: 906_000_000, sha256: null }, requeued: 1 }), [], NOW, '');
    expect(card.lines).toEqual([
      'Checkpoint: /home/lab/ckpt (906.0 MB), on the machine that trained it.',
      "Validation action error 7.65: the mean absolute difference between the model's action and the recorded one, one step at a time, on held-out demo frames. It does not say whether a rollout succeeds.",
      'Round 2, trained from SmolVLA.',
      'Demos: lerobot/svla_so101_pickplace (10 episodes).',
      'Recoveries: 3 runs collected on pick r0 + Rules, 2026-11-12.',
      'Re-queued once: the runner stopped reporting for 2 minutes, so the job went back to the queue.',
    ]);
    expect(card).toMatchObject({ canCancel: false, canRequeue: false, showLog: false });
    expect(jobCard(job({ state: 'done' }), [], NOW, '').lines).toContain('No validation number: the runner reported none for this job.');
  });

  it('failed shows the reason and the log, cancelled does not, and both can be queued again', () => {
    expect(jobCard(job({ state: 'failed', failureReason: 'lerobot-train stopped with exit code 1.' }), [], NOW, '')).toMatchObject({
      pill: 'Failed', lines: ['lerobot-train stopped with exit code 1.', 'No model was made.'], showLog: true, canRequeue: true, canCancel: false,
    });
    expect(jobCard(job({ state: 'failed', cancelled: true, failureReason: 'The job was cancelled from AfterShock.' }), [], NOW, '')).toMatchObject({
      pill: 'Cancelled', lines: ['The job was cancelled from AfterShock.', 'No model was made. Queue it again to train it after all.'], showLog: false, canRequeue: true,
    });
  });
});

describe('the estimate before Train', () => {
  const estimates: Estimates = {
    episodes: 10, frames: 3000, without_files: 29, after_options: { episodes: 9, frames: 2500, excluded_runs: 1 },
    gpu_memory_gb: { min: 10, max: 16, reason: 'SmolVLA needs about 10 to 16 GB of GPU memory. Source: the LeRobot hardware guide.' },
    wall_clock_s: { value: null, reason: 'No finished job has reported its pace yet.' },
    seconds_per_step: { value: null, reason: 'No finished job has reported its pace yet.' },
    unsupported: null,
  };

  it('a number nobody measured is a sentence, never a number', () => {
    expect(estimateSummary(estimates)).toBe('GPU 10 to 16 GB · time not measured yet');
    expect(estimateSummary({ ...estimates, wall_clock_s: { value: 290, reason: '' }, gpu_memory_gb: { min: 70, max: null, reason: '' } })).toBe('GPU over 70 GB · about 5 min');
    expect(estimateSummary({ ...estimates, gpu_memory_gb: { min: null, max: null, reason: '' } })).toBe('GPU memory not published · time not measured yet');
    expect(estimateSummary(null)).toBe('Estimate not loaded');
    const lines = estimateLines(estimates);
    expect(lines.map((l) => [l.id, l.value])).toEqual([['memory', '10 to 16 GB'], ['time', null], ['data', '10 runs · 3,000 frames'], ['kept', '9 runs · 2,500 frames']]);
    expect(lines[1].reason).toBe('No finished job has reported its pace yet.');
    expect(lines[2].reason).toBe('29 picked runs and demo episodes have no stored files and cannot train. Only runs that came from the logger or an import have files.');
    expect(lines[3].reason).toBe('The options leave out 500 frames. 1 run excluded in Review is left out. The held-out share of the demos comes off this for validation.');
  });

  it('formats steps and durations', () => {
    expect([10_000, 60, 1, 2500].map(stepsText)).toEqual(['10k steps', '60 steps', '1 step', '2,500 steps']);
    expect([4, 89, 115, 5400, 86_400].map(durationText)).toEqual(['4 s', '89 s', '2 min', '1.5 h', '24 h']);
  });

  it('sends the setup as the job request spells it', () => {
    expect(wireSetup({ ...DEFAULT_SETUP, steps: 60, batchSize: 4, trimBeforeTakeoverS: 0.5, rescueWeight: 2 }, false)).toEqual({
      steps: 60, batch_size: 4, holdout_fraction: 0.1,
      data: { options: { trim_before_takeover_s: 0.5, rescue_weight: 2, include_recovery: false, exclude_flagged_corrections: true } },
    });
  });

  it('draws the loss over the steps of the job', () => {
    expect(lossPath([{ step: 0, loss: 1 }, { step: 30, loss: 0.5 }, { step: 60, loss: 0.75 }], 60)).toEqual({ d: 'M0.00 0.00 L50.00 100.00 L100.00 50.00', min: 0.5, max: 1 });
    expect(lossPath([{ step: 0, loss: 1 }], 60)).toBeNull();
  });
});

describe('the frames the data options leave', () => {
  // The same run and the same answers as plan_frames in packages/runner-py/tests/test_dataset.py.
  const DRIVE = [
    { kind: 'policy' as const, start: 0, end: 10 }, { kind: 'recovery' as const, start: 10, end: 14 },
    { kind: 'correction' as const, start: 14, end: 20 }, { kind: 'policy' as const, start: 20, end: 30 },
  ];
  const options = (over: Partial<{ trim_before_takeover_s: number; include_recovery: boolean }> = {}) => ({ trim_before_takeover_s: 0, include_recovery: true, ...over });

  it('counts what the runner keeps', () => {
    expect(keptFrames(DRIVE, 30, 30, options())).toBe(30);
    expect(keptFrames(DRIVE, 30, 30, options({ trim_before_takeover_s: 0.1 }))).toBe(27);
    expect(keptFrames(DRIVE, 30, 30, options({ trim_before_takeover_s: 5 }))).toBe(20);
    expect(keptFrames(DRIVE, 30, 30, options({ include_recovery: false }))).toBe(26);
    expect(keptFrames(DRIVE, 30, 30, options({ trim_before_takeover_s: 0.1 }), [{ start: 14, end: 20 }])).toBe(21);
    expect(keptFrames(DRIVE, 30, 30, options(), [{ start: 25, end: 99 }])).toBe(25);
  });

  it('a demonstration keeps every frame whatever the options', () => {
    const demo = [{ kind: 'recovery' as const, start: 0, end: 8 }, { kind: 'correction' as const, start: 8, end: 30 }];
    expect(keptFrames(demo, 30, 30, options({ include_recovery: false, trim_before_takeover_s: 1 }))).toBe(30);
  });
});

describe('the recipe', () => {
  it('counts a picked run a person drove from start to end as a teleop demo, not a rescue', () => {
    const packs = seedPacks(4);
    const demos = seedDemos();
    expect(recipeCounts(packs, demos)).toEqual({ teleop: 20, rec: 9 });
    packs.push({ ...packs[0], model: 'lerobot/svla_so101_pickplace', runs: [{ e: 0, o: 's', n: 300, t: '10:00', s: [['e', 0, 300]], tr: true }, { e: 1, o: 's', n: 300, t: '10:01', s: [['e', 0, 300]], tr: false }] });
    expect(recipeCounts(packs, demos)).toEqual({ teleop: 21, rec: 9 });
  });
});
