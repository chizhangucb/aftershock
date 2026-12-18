// What Train can say before a job starts. GPU memory comes from published tables; time comes only from a pace a runner measured.
import type { Backend, Estimates, WireFamily } from './contract';

export type ModelFamily = 'pi0.5' | 'SmolVLA' | 'Dream-1';
export const WIRE_FAMILY: Record<ModelFamily, WireFamily> = { 'pi0.5': 'pi05', SmolVLA: 'smolvla', 'Dream-1': 'other' };
/** The backend that trains a family when the request names none. */
export const DEFAULT_BACKEND: Record<WireFamily, Backend> = { pi05: 'openpi', smolvla: 'lerobot', other: 'lerobot' };
/** Where lerobot-train loads a family's untouched base weights from. */
export const BASE_HUB_PATH: Partial<Record<WireFamily, string>> = { smolvla: 'lerobot/smolvla_base' };
/** lerobot-train's own default. */
export const DEFAULT_BATCH_SIZE = 8;
export const DEFAULT_STEPS = 10_000;

const OPENPI_SOURCE = 'Source: the openpi README memory table.';
const LEROBOT_SOURCE = 'Source: the LeRobot hardware guide.';

/** Published GPU memory per family and method, in GB. A bound nobody published is null. */
const GPU_MEMORY: Record<WireFamily, Record<'full' | 'lora', Estimates['gpu_memory_gb']>> = {
  pi05: {
    lora: { min: 24, max: 40, reason: `pi0.5 with LoRA needs about 24 to 40 GB of GPU memory. ${OPENPI_SOURCE}` },
    full: { min: 70, max: null, reason: `A full fine-tune of pi0.5 needs over 70 GB of GPU memory. ${OPENPI_SOURCE}` },
  },
  smolvla: {
    lora: { min: 10, max: 16, reason: `SmolVLA needs about 10 to 16 GB of GPU memory. ${LEROBOT_SOURCE}` },
    full: { min: 10, max: 16, reason: `SmolVLA needs about 10 to 16 GB of GPU memory. ${LEROBOT_SOURCE}` },
  },
  other: {
    lora: { min: null, max: null, reason: 'Nobody has published a GPU memory figure for this model family.' },
    full: { min: null, max: null, reason: 'Nobody has published a GPU memory figure for this model family.' },
  },
};

/** Why a backend cannot run a family and method, in the runner's own words, or null. */
export function unsupported(backend: Backend, family: WireFamily, method: 'full' | 'lora'): string | null {
  if (family === 'other') return 'No runner trains this model family. A runner trains SmolVLA with lerobot-train and pi0.5 with openpi.';
  if (backend === 'lerobot') {
    if (family === 'pi05') return 'pi0.5 trains with openpi, not with lerobot-train.';
    if (method === 'lora') return 'This runner trains SmolVLA in full only. LoRA through lerobot-train is not wired up.';
    return null;
  }
  if (family !== 'pi05') return 'openpi trains pi0.5 only.';
  return null;
}

/** The pace of an earlier job that matches this one. */
export interface MeasuredPace {
  secondsPerStep: number;
  model: string;
  runner: string | null;
  gpu: string | null;
}

export interface EstimateFacts {
  backend: Backend;
  family: WireFamily;
  method: 'full' | 'lora';
  steps: number;
  batchSize: number;
  episodes: number;
  frames: number;
  withoutFiles: number;
  afterOptions: NonNullable<Estimates['after_options']>;
  pace: MeasuredPace | null;
}

const round = (seconds: number) => (seconds >= 10 ? Math.round(seconds) : Math.round(seconds * 100) / 100);

export function estimate(facts: EstimateFacts): Estimates {
  const { pace } = facts;
  const where = pace ? `on ${pace.runner ? `"${pace.runner}"` : 'a runner'} (${pace.gpu ?? 'no GPU'}), in the job that made "${pace.model}"` : '';
  const noPace = `No finished job with this backend, base family, method and batch size ${facts.batchSize} has reported its pace yet, so there is no measured time to go by.`;
  return {
    episodes: facts.episodes,
    frames: facts.frames,
    without_files: facts.withoutFiles,
    after_options: facts.afterOptions,
    gpu_memory_gb: GPU_MEMORY[facts.family][facts.method],
    seconds_per_step: pace ? { value: round(pace.secondsPerStep), reason: `Measured ${where}.` } : { value: null, reason: noPace },
    wall_clock_s: pace
      ? {
          value: Math.round(pace.secondsPerStep * facts.steps),
          reason: `${facts.steps} steps at ${round(pace.secondsPerStep)} s per step, the pace measured ${where}. Building the data and the validation at the end come on top.`,
        }
      : { value: null, reason: noPace },
    unsupported: unsupported(facts.backend, facts.family, facts.method),
  };
}
