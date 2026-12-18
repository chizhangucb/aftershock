import { fail, ok, type Result } from './result';

export interface Smoothness {
  frames: number;
  joints: number;
  fps: number;
  seconds: number;
  /** Largest joint-space speed, in position units per second. */
  peakSpeed: number;
  /** Log dimensionless jerk. Closer to zero is smoother; a minimum-jerk reach scores about -5.3. */
  ldlj: number;
}

/**
 * Smoothness of one run as log dimensionless jerk (Balasubramanian et al. 2015): -ln(T^3 / peak speed^2 * integral of |jerk|^2 dt).
 * `positions[frame][joint]` at a fixed frame rate. Speed and jerk are forward differences, with all joints taken as one vector.
 * The scale by duration and peak speed makes the number independent of how long or how large the motion was.
 */
export function smoothness(input: { positions: readonly (readonly number[])[]; fps: number }): Result<Smoothness> {
  const { positions, fps } = input;
  if (!Number.isFinite(fps) || fps <= 0) return fail('out_of_range', `fps = ${fps} is not a positive number`);
  const frames = positions.length;
  if (frames < 4) return fail('too_short', `jerk needs four frames or more, got ${frames}`);
  const joints = positions[0]!.length;
  if (joints === 0) return fail('no_runs', 'the frames have no joints');
  for (const [i, frame] of positions.entries()) {
    if (frame.length !== joints) return fail('out_of_range', `frame ${i} has ${frame.length} joints, frame 0 has ${joints}`);
    if (!frame.every(Number.isFinite)) return fail('out_of_range', `frame ${i} holds a value that is not a finite number`);
  }
  let peakSquared = 0;
  for (let i = 0; i + 1 < frames; i++) {
    let speedSquared = 0;
    for (let j = 0; j < joints; j++) speedSquared += ((positions[i + 1]![j]! - positions[i]![j]!) * fps) ** 2;
    if (speedSquared > peakSquared) peakSquared = speedSquared;
  }
  if (peakSquared === 0) return fail('no_movement', 'the arm did not move');
  let jerkSquared = 0;
  for (let i = 0; i + 3 < frames; i++) {
    for (let j = 0; j < joints; j++) {
      const third = positions[i + 3]![j]! - 3 * positions[i + 2]![j]! + 3 * positions[i + 1]![j]! - positions[i]![j]!;
      jerkSquared += (third * fps * fps * fps) ** 2;
    }
  }
  const seconds = (frames - 1) / fps;
  // Constant speed has zero jerk; the measure has no finite value there, and nothing real moves that way.
  if (jerkSquared === 0) return fail('no_variation', 'the motion has no jerk at all, so the measure has no finite value');
  return ok({ frames, joints, fps, seconds, peakSpeed: Math.sqrt(peakSquared), ldlj: -Math.log(((seconds ** 3) / peakSquared) * (jerkSquared / fps)) });
}
