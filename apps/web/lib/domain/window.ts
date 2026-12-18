/**
 * Rows kept in the page above and below the ones in view. A pack of the seeded size (40 runs) is whole in the page at any window height
 * the app is used at, so finding a run with the browser's own search works there; a long pack keeps about this many rows either side.
 */
export const OVERSCAN = 30;
/** The window moves in steps of this many rows, so a scroll redraws the list once per step and not once per pixel. */
const STEP = 10;
/** Rows drawn before the list has been measured, which is also what the server renders. */
const UNMEASURED = 2 * OVERSCAN + STEP;

export interface Window {
  /** Rows `start` up to, not including, `end` are in the page. */
  start: number;
  end: number;
}

/** Which rows of a list of equal-height rows are in the page, given how far the list has scrolled past its first row. */
export function windowOf(count: number, rowHeight: number, scrolled: number, viewHeight: number): Window {
  if (!(rowHeight > 0) || !(viewHeight > 0)) return { start: 0, end: Math.min(count, UNMEASURED) };
  const first = Math.floor(Math.max(0, scrolled) / rowHeight);
  const last = Math.ceil((Math.max(0, scrolled) + viewHeight) / rowHeight);
  const start = Math.max(0, Math.floor((first - OVERSCAN) / STEP) * STEP);
  const end = Math.min(count, Math.ceil((last + OVERSCAN) / STEP) * STEP);
  return { start: Math.min(start, end), end };
}

/**
 * How far a list must be scrolled for row `index` to be in view, or null when it already is.
 * `scrolled` and the answer count from the top of the first row; `viewHeight` is the room for rows.
 */
export function scrollToShow(index: number, rowHeight: number, scrolled: number, viewHeight: number): number | null {
  const top = index * rowHeight;
  if (top < scrolled) return top;
  if (top + rowHeight > scrolled + viewHeight) return top + rowHeight - viewHeight;
  return null;
}
