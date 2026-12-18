import type { StoredFile } from './media';

/** One line per joint: `state[j][frame]`. A policy value is null on a frame the policy proposed nothing for. */
export interface FrameSeries {
  frames: number;
  state: number[][];
  /** The action that was sent to the robot. */
  action: number[][];
  /** The action the policy proposed; it differs from `action` while a human drives. */
  policy: (number | null)[][];
}

const STATE = 'observation.state';
const ACTION = 'action';
const POLICY = 'policy_action';

type Row = Record<string, ArrayLike<number> | null | undefined>;

/** Turns rows of per-frame vectors into one array per joint. */
export function seriesOf(rows: readonly Row[]): FrameSeries {
  const joints = (column: string) => rows.find((r) => r[column])?.[column]?.length ?? 0;
  const lines = <T>(column: string, missing: T) =>
    Array.from({ length: joints(column) }, (_, j) => rows.map((r) => (r[column] ? Number(r[column]![j]) : missing)));
  return { frames: rows.length, state: lines(STATE, NaN), action: lines(ACTION, NaN), policy: lines<number | null>(POLICY, null) };
}

/** The reader's first request is this large anyway, to find the footer. A file within it is read in that one request. */
const ONE_REQUEST_BYTES = 512 * 1024;

async function wholeFile(file: StoredFile) {
  const response = await fetch(file.url, { headers: { range: `bytes=0-${file.size - 1}` } });
  if (!response.ok) throw new Error(`the frames table answered ${response.status}`);
  const bytes = await response.arrayBuffer();
  return { byteLength: bytes.byteLength, slice: (start: number, end?: number) => bytes.slice(start, end) };
}

/**
 * Reads the three vector columns of a run's frames.parquet straight from its signed URL, by range requests: one for a file of up to
 * 512 KB (about two minutes at 30 fps), and for a longer one the footer and then only the byte ranges of those columns.
 * The parquet code loads when the first run with frames opens.
 */
export async function loadFrames(file: StoredFile): Promise<FrameSeries> {
  const { asyncBufferFromUrl, parquetReadObjects } = await import('hyparquet');
  const buffer = file.size <= ONE_REQUEST_BYTES ? await wholeFile(file) : await asyncBufferFromUrl({ url: file.url, byteLength: file.size });
  const rows = (await parquetReadObjects({ file: buffer, columns: [STATE, ACTION, POLICY] })) as Row[];
  if (!rows.length) throw new Error('the frames table is empty');
  return seriesOf(rows);
}

/** The smallest and largest finite value of some lines, widened a little so a flat line does not sit on the edge. */
export function extent(lines: readonly (readonly (number | null)[])[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const line of lines) {
    for (const v of line) {
      if (v == null || !Number.isFinite(v)) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  if (lo > hi) return [0, 1];
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.06;
  return [lo - pad, hi + pad];
}

/**
 * An SVG path of one line in a box `width` by `height`, x by frame and y by value. A gap in the values breaks the line.
 * A run longer than the box is wide is drawn every `stride` frames: more points than pixels add nothing to see.
 */
export function linePath(values: readonly (number | null)[], [lo, hi]: [number, number], width: number, height: number): string {
  const n = values.length;
  const stride = Math.max(1, Math.ceil(n / width));
  let path = '';
  let pen = false;
  for (let i = 0; i < n; i += stride) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) {
      pen = false;
      continue;
    }
    const x = n > 1 ? (i / (n - 1)) * width : 0;
    const y = height - ((v - lo) / (hi - lo)) * height;
    path += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  }
  return path;
}
