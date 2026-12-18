// B5. The Run screen against a local runner: what the runner says (protocol v1, plane B) and what the screen makes of it.
import type { ApiStation, ArmCommand, ArmState, EpisodeDriver } from '../contract';

export type DriveState = 'idle' | 'running' | 'paused' | 'syncing' | 'human' | 'ended';
export type DriveCommand = 'run' | 'pause' | 'takeover' | 'handback' | 'end';
export type EpisodeOutcome = 'success' | 'failure' | 'aborted';

export interface RunnerCorrection {
  start_frame: number;
  end_frame: number;
  jump_deg: number;
  flagged: boolean;
}

/** The body of GET /status, and of every accepted command. */
export interface RunnerStatus {
  /** The station the runner drives, as it was started with --station. A page of another station uses nothing it says. */
  station: string;
  mode: 'robot' | 'replay';
  /** Starts with "REPLAY" when the runner plays a recording back. */
  replay_label?: string;
  robot_type: string | null;
  cameras: string[];
  fps: number;
  policy: { name: string | null; loaded: boolean };
  state: DriveState;
  jump_threshold_deg: number;
  episode?: {
    id: string | null; t_frames: number; driver: 'human' | 'policy'; task: string | null; source_ref: string | null; corrections: RunnerCorrection[];
    /** The subtask the policy says it is on: its index, and its name when the policy has a subtask list of its own. Null or absent when it does not say. */
    subtask?: { index: number; name: string | null } | null;
  };
  sync?: { progress: number; joint_error_deg: number | null };
  /** After a run was saved: where it is on its way to AfterShock. */
  upload?: { state: 'waiting' | 'uploaded' | 'refused' | 'off'; reason?: string };
  note?: string;
}

/** The human gets control once the largest joint error between leader and follower is this small. The runner decides; this is its number. */
export const SYNC_TOLERANCE_DEG = 2;
export const DEFAULT_RUNNER_ADDRESS = 'http://127.0.0.1:8642';

export const isReplayRunner = (status: Pick<RunnerStatus, 'mode'>) => status.mode === 'replay';
/** An episode is open: frames are being recorded or wait for their outcome. */
export const isDriving = (state: DriveState) => state === 'running' || state === 'paused' || state === 'syncing' || state === 'human';

const ARM_OF: Record<DriveState, ArmState> = { idle: 'idle', ended: 'idle', running: 'policy_running', paused: 'needs_help', syncing: 'human_driving', human: 'human_driving' };
/**
 * B12. The arm's state for the station list. A paused policy waits for a person, so it needs help; from the moment a takeover
 * starts the arm is a person's. A run that was stopped and waits for its outcome is over for the arm. Null status: no runner answers.
 */
export const armStateOf = (state: DriveState | null, marking: boolean): ArmState => (state === null || marking ? 'idle' : ARM_OF[state]);
export const ARM_TEXT: Record<ArmState, string> = { idle: 'idle', policy_running: 'policy running', needs_help: 'needs help', human_driving: 'human driving' };
const STATE_TEXT: Record<ApiStation['state'], string> = { idle: 'idle', recording: 'run in progress' };
const DRIVER_ARM: Record<EpisodeDriver, ArmState> = { policy: 'policy_running', human: 'human_driving' };
/**
 * What the station list says a station is doing. The arm's state when a Run screen reports one; else who drives the episode a
 * logger has open, in the same words; "run in progress" for an open episode whose logger does not say who drives.
 */
export const stationDoing = (st: Pick<ApiStation, 'arm' | 'state' | 'driver'>): string =>
  st.arm !== 'idle' ? ARM_TEXT[st.arm] : st.driver ? ARM_TEXT[DRIVER_ARM[st.driver]] : STATE_TEXT[st.state];
/** A person can take over an arm a policy holds; an idle arm has nothing to take, and a driven one is taken. */
export const canTakeOver = (arm: ArmState) => arm === 'policy_running' || arm === 'needs_help';
/** How often the Run screen repeats its arm report while a run is on, and after how long without one the server reads the arm as idle. */
export const ARM_REPORT_MS = 5000;
export const ARM_STALE_S = 15;
/** How often the Run screen that drives an arm asks whether Take over was pressed for it in the station list. */
export const ARM_COMMAND_POLL_MS = 1000;
/** A Take over nobody acted on is dropped after this long, so it cannot move an arm later, when nobody expects it. */
export const TAKEOVER_REQUEST_S = 15;

/** The answer of GET /api/stations/arm, read once where it arrives. Anything that is not a take-over command with an id is no command. */
export function parseArmCommand(answer: unknown): ArmCommand | null {
  const command = (answer as { command?: { kind?: unknown; id?: unknown } } | null)?.command;
  return command && command.kind === 'takeover' && typeof command.id === 'string' && command.id ? { kind: 'takeover', id: command.id } : null;
}

export interface DrivePill {
  className: string;
  text: string;
}

const PILLS: Record<DriveState, DrivePill> = {
  idle: { className: 'pill', text: 'Ready' },
  running: { className: 'pill b', text: 'Policy' },
  paused: { className: 'pill', text: 'Paused' },
  syncing: { className: 'pill e', text: 'Syncing' },
  human: { className: 'pill e', text: 'Human' },
  ended: { className: 'pill', text: 'Saved' },
};
export const drivePill = (state: DriveState): DrivePill => PILLS[state];

/** The line of the handover: the joint error on its way down to the threshold at which the human gets control. */
export function syncLine(sync: RunnerStatus['sync']): string {
  const error = sync?.joint_error_deg;
  return error === null || error === undefined
    ? `Moving the leader arm to the follower. You get control at ${SYNC_TOLERANCE_DEG}° of joint error.`
    : `Joint error ${error.toFixed(1)}°. You get control at ${SYNC_TOLERANCE_DEG}°.`;
}

/** What the screen says about a takeover that began with a jump above the threshold, or null. The newest flagged correction speaks. */
export function jumpNotice(status: Pick<RunnerStatus, 'episode' | 'jump_threshold_deg'>): string | null {
  const flagged = status.episode?.corrections.filter((c) => c.flagged).at(-1);
  if (!flagged) return null;
  return `Jump of ${flagged.jump_deg.toFixed(1)}° at the takeover, above the ${status.jump_threshold_deg}° threshold. This correction is flagged and left out of training packs by default.`;
}

const SAVED_AS: Record<EpisodeOutcome, string> = { success: 'success', failure: 'failed', aborted: 'aborted' };

/**
 * The line under the picture once a run is saved: its outcome, that it was a replay when it was, and where its upload is.
 * `arrived`: the page has the run from AfterShock.
 */
export function savedLine(outcome: EpisodeOutcome, replay: boolean, upload: RunnerStatus['upload'], arrived: boolean): string {
  const where = arrived
    ? 'it is in Review'
    : upload?.state === 'refused'
      ? 'AfterShock refused the upload'
      : upload?.state === 'off'
        ? 'kept on the runner\'s machine only'
        : 'waiting for the upload';
  return `Saved as ${SAVED_AS[outcome]}${replay ? ' · REPLAY' : ''} · ${where}`;
}

/** Why a saved run is not in Review, in the runner's or the server's words, or null. */
export const uploadTrouble = (upload: RunnerStatus['upload']): string | null => (upload && upload.state !== 'uploaded' && upload.reason ? upload.reason : null);

export interface DriveButtons {
  /** The toolbar button: start a run, or stop the one that is going. */
  run: 'Run' | 'Stop';
  pause: 'Pause' | 'Resume' | null;
  take: 'Take over' | 'Hand back' | 'Cancel takeover' | null;
  /** Success, Fail and Aborted show: the run was stopped and waits for its outcome. */
  mark: boolean;
}

/** `marking`: Stop was pressed and the outcome has not been given yet. */
export function driveButtons(state: DriveState, marking: boolean): DriveButtons {
  if (!isDriving(state)) return { run: 'Run', pause: null, take: null, mark: false };
  if (marking) return { run: 'Stop', pause: null, take: null, mark: true };
  return {
    run: 'Stop',
    pause: state === 'running' ? 'Pause' : state === 'paused' ? 'Resume' : null,
    take: state === 'human' ? 'Hand back' : state === 'syncing' ? 'Cancel takeover' : 'Take over',
    mark: false,
  };
}

/** What a key does during a run, or null when the key is left to the browser. `stop` is the screen's own step before `end`. */
export type KeyAction = DriveCommand | 'stop';

/**
 * The keys of lerobot's human-in-the-loop control: Space pauses and resumes, Tab starts a correction while paused and ends one
 * while the human drives, Esc stops the run. Tab is taken only in those states, and never with Shift, so the keyboard can
 * always leave. Enter is not listed: after a stop the focus is on Success, where Enter is the browser's own press.
 */
export function driveKey(state: DriveState, marking: boolean, key: string, shift: boolean): KeyAction | null {
  if (!isDriving(state) || marking) return null;
  if (key === 'Escape') return 'stop';
  if (key === ' ') return state === 'running' || state === 'paused' ? 'pause' : null;
  if (key === 'Tab' && !shift) return state === 'paused' ? 'takeover' : state === 'human' || state === 'syncing' ? 'handback' : null;
  return null;
}

export const DRIVE_KEYS: { keys: string; does: string }[] = [
  { keys: 'Space', does: 'Pause the policy, or resume it' },
  { keys: 'Tab', does: 'While paused: take over. While you drive: hand back' },
  { keys: 'Esc', does: 'Stop the run, then mark it' },
  { keys: 'Enter', does: 'After a stop: save the run with the marked outcome' },
];

/** One stretch of the live bar: who drove from frame `start` for `frames` frames. */
export type DriveSeg = [driver: 'b' | 'e', start: number, frames: number];

/** The live bar's stretches after one more status: the last one grows, or a new one starts when the driver changed. */
export function growSegs(segs: readonly DriveSeg[], frames: number, driver: 'human' | 'policy'): DriveSeg[] {
  const d = driver === 'human' ? 'e' : 'b';
  const last = segs.at(-1);
  if (!last) return [[d, 0, frames]];
  if (last[0] === d) return [...segs.slice(0, -1), [d, last[1], Math.max(last[2], frames - last[1])]];
  const start = last[1] + last[2];
  return [...segs, [d, start, Math.max(0, frames - start)]];
}

/** The commands that start the runner the screen talks to, for the dialog. */
export const driveCommands = (origin: string, station: string) => ({
  replay: `aftershock-runner drive --origin ${origin} --station ${station} --replay <LeRobot dataset dir>`,
  robot: `aftershock-runner drive --origin ${origin} --station ${station} --robot-port /dev/ttyACM0 --leader-port /dev/ttyACM1 --camera top=0 --checkpoint "<model>=<checkpoint dir>"`,
});
