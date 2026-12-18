import { EPISODE_OUTCOMES, FRAMES_FILE, cameraKey, videoFile, type EpisodeCheck, type EpisodeOutcome, type Manifest } from './contract';

/** Measured fps may swing this far around the nominal rate before the check says so. */
export const FPS_TOLERANCE = 0.1;

export interface Judged {
  /** Why the episode cannot become a run. Empty when it is accepted. */
  refusals: string[];
  /** What the Station "Check" line shows. On a refusal its reasons start with the refusals. */
  check: EpisodeCheck;
  outcome: EpisodeOutcome | null;
}

export interface EpisodeFacts {
  source: 'logger' | 'import';
  /** The nominal rate the episode was started with. */
  fps: number;
  /** Camera names the station knows. */
  stationCameras: readonly string[];
  outcome: string | null | undefined;
  manifest: Manifest;
  /** Whether a file of the manifest is in the store with the size and hash the manifest gives. */
  isStored: (file: Manifest['files'][number]) => boolean;
}

const isOutcome = (x: unknown): x is EpisodeOutcome => (EPISODE_OUTCOMES as readonly unknown[]).includes(x);

/** True when a run-length list, of drivers or of subtasks, covers frames 0..frames with no gap and no overlap. */
export function runsCover(runs: readonly (readonly [unknown, number, number])[], frames: number): boolean {
  let at = 0;
  for (const [, start, length] of runs) {
    if (start !== at) return false;
    at += length;
  }
  return frames > 0 && at === frames;
}

/**
 * Judges an episode from its manifest and from what is stored. The server never opens the parquet or the videos.
 * A missing required field refuses the episode; an unstable frame rate or a missing policy action only fails the check.
 */
export function judgeEpisode(facts: EpisodeFacts): Judged {
  const { manifest } = facts;
  const present = new Set(manifest.features_present);
  const listed = new Set(manifest.files.map((f) => f.name));
  const outcome = isOutcome(facts.outcome) ? facts.outcome : null;
  const withoutVideo = manifest.cameras.filter((c) => c.frames === 0 || !listed.has(videoFile(c.name)));
  const fields = {
    cameras: manifest.cameras.length > 0 && withoutVideo.length === 0,
    joints: present.has('observation.state'),
    driver: (present.has('driver') || present.has('intervention')) && manifest.drivers.length > 0,
    policy_action: manifest.has_policy_action,
    outcome: outcome !== null,
  };

  const refusals: string[] = [];
  if (!manifest.cameras.length) refusals.push('The episode has no camera stream.');
  for (const c of withoutVideo) refusals.push(`The camera "${c.name}" has no video: the manifest lists no frames or no file ${videoFile(c.name)} for it.`);
  if (!fields.joints) refusals.push('The episode has no joint state (observation.state).');
  if (!fields.driver) refusals.push('The episode does not say who drove: it has no driver column.');
  if (!fields.outcome) refusals.push('The episode has no outcome. End it with success, failure or aborted.');
  if (!runsCover(manifest.drivers, manifest.frames)) refusals.push(`The driver segments do not cover every frame from 0 to ${manifest.frames}.`);
  if (manifest.subtasks && !runsCover(manifest.subtasks, manifest.frames)) refusals.push(`The subtask segments do not cover every frame from 0 to ${manifest.frames}.`);
  for (const c of manifest.corrections ?? []) {
    if (c.end_frame <= c.start_frame || c.end_frame > manifest.frames) refusals.push(`A correction covers frames ${c.start_frame} to ${c.end_frame}, but the episode has ${manifest.frames} frames.`);
  }
  for (const x of manifest.failure_events ?? []) {
    if (x.frame >= manifest.frames) refusals.push(`A failure event is on frame ${x.frame}, but the episode has ${manifest.frames} frames.`);
  }
  if (!listed.has(FRAMES_FILE)) refusals.push(`The manifest does not list ${FRAMES_FILE}.`);
  for (const f of manifest.files) if (!facts.isStored(f)) refusals.push(`The file "${f.name}" is not stored, or its size or hash differs from the manifest.`);

  const soft: string[] = [];
  const { min, max } = manifest.fps_measured;
  if (Math.abs(max - min) > FPS_TOLERANCE * facts.fps) soft.push(`The frame rate was not stable: it ran between ${min} and ${max} fps at a nominal ${facts.fps}.`);
  if (!fields.policy_action) soft.push('The episode has no policy action.');
  if (facts.source === 'import') {
    const known = new Set(facts.stationCameras);
    const unknown = manifest.cameras.map((c) => c.name).filter((n) => !known.has(cameraKey(n)));
    if (unknown.length) soft.push(`The station has no camera named ${unknown.map((n) => `"${n}"`).join(', ')}. It has: ${facts.stationCameras.join(', ')}.`);
  }

  const reasons = [...refusals, ...soft];
  return { refusals, check: { ok: reasons.length === 0, fields, reasons }, outcome };
}
