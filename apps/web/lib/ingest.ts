// The parts of the ingest protocol the page needs as values. Nothing here touches Node, zod or the database.

export const FRAMES_FILE = 'frames.parquet';
/** "videos/<camera>.mp4"; the camera name is the first group. */
export const VIDEO_FILE = /^videos\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\.mp4$/;
export const videoFile = (camera: string) => `videos/${camera}.mp4`;

export interface EpisodeCheck {
  ok: boolean;
  fields: { cameras: boolean; joints: boolean; driver: boolean; policy_action: boolean; outcome: boolean };
  /** Plain sentences: what is missing or off. Empty exactly when `ok` is true. */
  reasons: string[];
}

/** A camera name without the LeRobot prefix: "observation.images.top" and "images.top" are the station's "top". */
export const cameraKey = (camera: string) => camera.replace(/^(observation\.)?images\./, '');

/**
 * Which stored cameras the stage plays: the top camera large, or else the first one, and the wrist camera, or else the next one, in the corner.
 * The logger sends its cameras sorted by name, so the first one is not the overhead view by itself.
 */
export function pickCameras(cams: readonly string[]): { top: string; pip: string | null } {
  const top = cams.find((c) => cameraKey(c) === 'top') ?? cams[0];
  const others = cams.filter((c) => c !== top);
  return { top, pip: others.find((c) => cameraKey(c) === 'wrist') ?? others[0] ?? null };
}

/** The Check line of the Station Setup popover in Watch mode, for the station's last episode. */
export const CHECK_OK = '✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.';
export const CHECK_NONE = 'No episode has arrived from the logger yet.';
export const checkLine = (check: EpisodeCheck | null): { tone: 'ok' | 'bad' | 'none'; text: string } =>
  !check ? { tone: 'none', text: CHECK_NONE } : check.ok ? { tone: 'ok', text: CHECK_OK } : { tone: 'bad', text: `✗ Last episode: ${check.reasons.join(' ')}` };
