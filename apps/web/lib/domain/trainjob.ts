// What the Train screen says about a training job and about the estimate before one: plain functions over what the server sent.
import type { ApiRunner, ApiTrainJob } from '../contract';
import type { DataOptions, Estimates } from '../server/train/contract';

/** What the Train screen lets a person set before pressing Train. The defaults are the server's. */
export interface TrainSetup {
  steps: number;
  batchSize: number;
  holdoutFraction: number;
  trimBeforeTakeoverS: number;
  rescueWeight: number;
  excludeFlagged: boolean;
}

export const DEFAULT_SETUP: TrainSetup = { steps: 10_000, batchSize: 8, holdoutFraction: 0.1, trimBeforeTakeoverS: 0, rescueWeight: 1, excludeFlagged: true };

/** "10k steps" for the prototype's default, the plain number otherwise. */
export const stepsText = (steps: number) => `${steps >= 1000 && steps % 1000 === 0 ? `${steps / 1000}k` : steps.toLocaleString('en-US')} step${steps === 1 ? '' : 's'}`;

/** The `data.options` of a job request. Recovery comes from the station's setting, which the Train screen also edits. */
export const wireOptions = (setup: TrainSetup, includeRecovery: boolean): Pick<DataOptions, 'trim_before_takeover_s' | 'rescue_weight' | 'include_recovery' | 'exclude_flagged_corrections'> => ({
  trim_before_takeover_s: setup.trimBeforeTakeoverS,
  rescue_weight: setup.rescueWeight,
  include_recovery: includeRecovery,
  exclude_flagged_corrections: setup.excludeFlagged,
});

export type WireSetup = ReturnType<typeof wireSetup>;

/** The part of a job request the setup decides. */
export function wireSetup(setup: TrainSetup, includeRecovery: boolean) {
  return {
    steps: setup.steps,
    batch_size: setup.batchSize,
    holdout_fraction: setup.holdoutFraction,
    data: { options: wireOptions(setup, includeRecovery) },
  };
}

export function durationText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const hours = seconds / 3600;
  return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
}

export function bytesText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** GPU memory as a short figure, or null when nobody published one. */
export function memoryText(memory: Estimates['gpu_memory_gb']): string | null {
  if (memory.min !== null && memory.max !== null) return `${memory.min} to ${memory.max} GB`;
  if (memory.min !== null) return `over ${memory.min} GB`;
  return null;
}

/** The one line of the closed estimate row. A number nobody measured is said in words, never made up. */
export function estimateSummary(estimates: Estimates | null): string {
  if (!estimates) return 'Estimate not loaded';
  const memory = memoryText(estimates.gpu_memory_gb);
  const time = estimates.wall_clock_s.value;
  return `${memory ? `GPU ${memory}` : 'GPU memory not published'} · ${time === null ? 'time not measured yet' : `about ${durationText(time)}`}`;
}

export interface EstimateLine {
  id: 'memory' | 'time' | 'data' | 'kept';
  label: string;
  /** Null when the number is not known; `reason` then stands in its place. */
  value: string | null;
  reason: string;
}

export function estimateLines(estimates: Estimates): EstimateLine[] {
  const after = estimates.after_options;
  const lines: EstimateLine[] = [
    { id: 'memory', label: 'GPU memory', value: memoryText(estimates.gpu_memory_gb), reason: estimates.gpu_memory_gb.reason },
    { id: 'time', label: 'Training time', value: estimates.wall_clock_s.value === null ? null : `about ${durationText(estimates.wall_clock_s.value)}`, reason: estimates.wall_clock_s.reason },
    {
      id: 'data',
      label: 'Can train',
      value: `${plural(estimates.episodes, 'run')} · ${plural(estimates.frames, 'frame')}`,
      reason: estimates.without_files
        ? `${plural(estimates.without_files, 'picked run or demo episode has', 'picked runs and demo episodes have')} no stored files and cannot train. Only runs that came from the logger or an import have files.`
        : 'Every picked run has stored files.',
    },
  ];
  if (after) {
    const dropped = estimates.frames - after.frames;
    lines.push({
      id: 'kept',
      label: 'After the options',
      value: `${plural(after.episodes, 'run')} · ${plural(after.frames, 'frame')}`,
      reason: [
        dropped > 0 ? `The options leave out ${plural(dropped, 'frame')}.` : 'The options leave out no frame.',
        after.excluded_runs ? `${plural(after.excluded_runs, 'run')} excluded in Review ${after.excluded_runs === 1 ? 'is' : 'are'} left out.` : '',
        'The held-out share of the demos comes off this for validation.',
      ].filter(Boolean).join(' '),
    });
  }
  return lines;
}

/** A runner counts as connected while it has asked for work or reported within this long. It asks every 5 s when idle. */
export const RUNNER_SEEN_MS = 45_000;

export function connectedRunners(runners: readonly ApiRunner[], now: number): ApiRunner[] {
  return runners.filter((r) => now - Date.parse(r.lastSeenAt) <= RUNNER_SEEN_MS);
}

/** The command that starts a runner for this AfterShock, as the runner's README gives it. The key itself is never on the page. */
export const runnerCommand = (origin: string) => `AFTERSHOCK_URL=${origin} AFTERSHOCK_API_KEY=<your API key> aftershock-runner train`;

export type CardPhase = 'sending' | 'blocked' | 'waiting' | 'queued' | 'claimed' | 'preparing' | 'training' | 'cancelling' | 'done' | 'cancelled' | 'failed';

export interface JobCard {
  phase: CardPhase;
  /** The state in one or two words. */
  pill: string;
  /** Full sentences, most important first. */
  lines: string[];
  /** Shown in mono under the lines: the command to start a runner. */
  command: string | null;
  /** 0 to 1 while training, null otherwise. */
  progress: number | null;
  canCancel: boolean;
  canRequeue: boolean;
  /** The last log lines belong on the card: the job failed. */
  showLog: boolean;
}

const PILL: Record<CardPhase, string> = {
  sending: 'Sending',
  blocked: 'Cannot start',
  waiting: 'Waiting for a runner',
  queued: 'Queued',
  claimed: 'Starting',
  preparing: 'Preparing data',
  training: 'Training',
  cancelling: 'Cancelling',
  done: 'Done',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

/** Which of its states a job is in, read from the job and from which runners are connected. */
export function phaseOf(job: ApiTrainJob, connected: number): CardPhase {
  if (job.state === 'done') return 'done';
  if (job.state === 'failed') return job.cancelled ? 'cancelled' : 'failed';
  if (job.cancelRequested) return 'cancelling';
  if (job.state === 'training') return 'training';
  if (job.state === 'preparing') return 'preparing';
  if (job.leased) return 'claimed';
  if (job.blockedReason) return 'blocked';
  return connected ? 'queued' : 'waiting';
}

const runnerName = (runner: { name: string; host: string }) => (runner.host && runner.host !== runner.name ? `"${runner.name}" on ${runner.host}` : `"${runner.name}"`);

const requeuedLine = (n: number) =>
  n ? `Re-queued ${n === 1 ? 'once' : `${n} times`}: the runner stopped reporting for 2 minutes, so the job went back to the queue.` : null;

export function datasetLine(job: ApiTrainJob): string | null {
  const built = job.progress.dataset;
  if (!built) return null;
  return [
    `Training data: ${plural(built.episodes, 'episode')}, ${plural(built.frames, 'frame')}.`,
    built.heldout_episodes ? `Held out for validation: ${plural(built.heldout_episodes, 'episode')}, ${plural(built.heldout_frames, 'frame')}.` : 'Nothing is held out for validation.',
    built.excluded_runs ? `${plural(built.excluded_runs, 'run')} excluded in Review ${built.excluded_runs === 1 ? 'was' : 'were'} left out.` : '',
  ].filter(Boolean).join(' ');
}

/** The validation number, worded as what it is: one step, open loop, on held-out frames. */
export function validationLine(job: ApiTrainJob): string {
  if (job.valActionError === null) return 'No validation number: the runner reported none for this job.';
  return `Validation action error ${job.valActionError.toPrecision(3)}: the mean absolute difference between the model's action and the recorded one, one step at a time, on held-out demo frames. It does not say whether a rollout succeeds.`;
}

export function lineageLines(job: ApiTrainJob): string[] {
  const { round, demoPacks, recoveryPacks } = job.lineage;
  return [
    `Round ${round}, trained from ${job.base}.`,
    demoPacks.length ? `Demos: ${demoPacks.map((p) => `${p.name} (${plural(p.episodes, 'episode')})`).join(', ')}.` : 'No demo packs.',
    recoveryPacks.length
      ? `Recoveries: ${recoveryPacks.map((p) => `${plural(p.runs, 'run')} collected on ${p.model}${p.planner ? ` + ${p.planner}` : ''}${p.day ? `, ${p.day}` : ''}`).join('; ')}.`
      : 'No recovery packs.',
  ];
}

/** The options a job was started with, as its receipt. */
export function receiptLine(job: ApiTrainJob): string | null {
  if (job.backend === null) return null;
  const o = job.options;
  return [
    `${stepsText(job.steps)}, batch ${job.batchSize ?? '?'}, ${job.backend}`,
    `held out ${Math.round(job.holdoutFraction * 100)}% of demos`,
    `trim ${o.trim_before_takeover_s ?? 0} s before each takeover`,
    `rescue frames weigh ${o.rescue_weight ?? 1}`,
    o.include_recovery === false ? 'recovery left out' : 'recovery included',
    o.exclude_flagged_corrections === false ? 'flagged corrections kept' : 'flagged corrections left out',
  ].join(' · ');
}

export function jobCard(job: ApiTrainJob | null, runners: readonly ApiRunner[], now: number, origin: string): JobCard {
  if (!job) {
    return { phase: 'sending', pill: PILL.sending, lines: ['Putting the job in the queue.'], command: null, progress: null, canCancel: false, canRequeue: false, showLog: false };
  }
  const connected = connectedRunners(runners, now);
  const phase = phaseOf(job, connected.length);
  const base = { phase, pill: PILL[phase], command: null, progress: null, canCancel: false, canRequeue: false, showLog: false } satisfies Partial<JobCard>;
  const requeued = requeuedLine(job.requeued);
  const lines = (...all: (string | null)[]) => all.filter((l): l is string => !!l);
  const holder = job.runner ? `Runner ${runnerName(job.runner)}` : 'A runner';
  switch (phase) {
    case 'blocked':
      return { ...base, lines: lines(job.blockedReason, requeued), canCancel: true };
    case 'waiting':
      return { ...base, lines: lines('No runner is connected. Start one on the machine that will train, with the API key from My account:', requeued), command: runnerCommand(origin), canCancel: true };
    case 'queued':
      return { ...base, lines: lines(`Runner ${runnerName(connected[0])} is connected and takes the job the next time it asks, within 5 seconds, unless it is busy with another job.`, requeued), canCancel: true };
    case 'claimed':
      return { ...base, lines: lines(`${holder} took the job and has not reported yet.`, requeued), canCancel: true };
    case 'preparing':
      return { ...base, lines: lines(`${holder} is downloading the runs and building the dataset.`, datasetLine(job), requeued), canCancel: true };
    case 'training': {
      const { step, totalSteps, loss, etaS } = job.progress;
      const at = step === null ? `Step 0 of ${totalSteps.toLocaleString('en-US')}` : `Step ${step.toLocaleString('en-US')} of ${totalSteps.toLocaleString('en-US')}`;
      const tail = [loss === null ? null : `loss ${loss.toPrecision(3)}`, etaS === null ? 'no time left to give yet' : `about ${durationText(etaS)} left`].filter(Boolean).join(' · ');
      return { ...base, lines: lines(`${at} · ${tail}`, `${holder} is training.`, datasetLine(job), requeued), progress: step === null ? 0 : Math.min(1, step / totalSteps), canCancel: true };
    }
    case 'cancelling':
      return { ...base, lines: lines(`Cancel sent. ${holder} stops the job the next time it reports, within 30 seconds.`) };
    case 'done':
      return {
        ...base,
        lines: lines(
          job.checkpoint ? `Checkpoint: ${job.checkpoint.uri} (${bytesText(job.checkpoint.sizeBytes)}), on the machine that trained it.` : null,
          validationLine(job),
          datasetLine(job),
          ...lineageLines(job),
          requeued,
        ),
      };
    case 'cancelled':
      return { ...base, lines: lines(job.failureReason, 'No model was made. Queue it again to train it after all.'), canRequeue: true };
    case 'failed':
      return { ...base, lines: lines(job.failureReason ?? 'The runner gave no reason.', 'No model was made.', requeued), canRequeue: true, showLog: true };
    default:
      return { ...base, lines: [] };
  }
}

/** Points of a loss curve as an SVG path in a 0..100 by 0..100 box, y down. Null with fewer than two points. */
export function lossPath(loss: readonly { step: number; loss: number }[], totalSteps: number): { d: string; min: number; max: number } | null {
  if (loss.length < 2) return null;
  const values = loss.map((p) => p.loss);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = loss.map((p, i) => `${i ? 'L' : 'M'}${((p.step / Math.max(1, totalSteps)) * 100).toFixed(2)} ${(100 - ((p.loss - min) / span) * 100).toFixed(2)}`).join(' ');
  return { d, min, max };
}

const ACTIVE: readonly ApiTrainJob['state'][] = ['queued', 'preparing', 'training'];
export const isActive = (job: ApiTrainJob) => ACTIVE.includes(job.state);
/** Seeded receipts never went through the queue; they have no card. */
export const isQueueJob = (job: ApiTrainJob) => job.backend !== null;
