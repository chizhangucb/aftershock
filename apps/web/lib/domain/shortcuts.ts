/** Everything a key can do on Review. The handler must answer each one, so a new row here does not compile until it is wired. */
export type ShortcutAction =
  | 'playPause' | 'frameBack' | 'frameForward' | 'secondBack' | 'secondForward'
  | 'slower' | 'pause' | 'faster'
  | 'prevBoundary' | 'nextBoundary'
  | 'nextRun' | 'prevRun'
  | 'success' | 'fail' | 'edit'
  | 'undo' | 'redo'
  | 'confirm' | 'nextUnlabelled' | 'select'
  | 'quality1' | 'quality2' | 'quality3' | 'quality4' | 'quality5' | 'quality0'
  | 'sheet';

export const SHORTCUT_GROUPS = ['Playback', 'Runs', 'Labels', 'Help'] as const;

export interface Shortcut {
  /** `KeyboardEvent.key`, in lower case. */
  key: string;
  /** Missing: Shift may be held or not, as it must be to type "?" on most keyboards. */
  shift?: boolean;
  /** Cmd on a Mac, Ctrl elsewhere. */
  mod?: true;
  /** The key as the sheet shows it. */
  show: string;
  does: string;
  action: ShortcutAction;
  group: (typeof SHORTCUT_GROUPS)[number];
}

/** The Review keys of SPEC B3. This one table is what the key handler looks keys up in and what the shortcut sheet lists. */
export const SHORTCUTS: readonly Shortcut[] = [
  { key: ' ', shift: false, show: 'Space', does: 'Play or pause', action: 'playPause', group: 'Playback' },
  { key: 'arrowleft', shift: false, show: '←', does: 'Back one frame', action: 'frameBack', group: 'Playback' },
  { key: 'arrowright', shift: false, show: '→', does: 'Forward one frame', action: 'frameForward', group: 'Playback' },
  { key: 'arrowleft', shift: true, show: 'Shift ←', does: 'Back one second', action: 'secondBack', group: 'Playback' },
  { key: 'arrowright', shift: true, show: 'Shift →', does: 'Forward one second', action: 'secondForward', group: 'Playback' },
  { key: 'j', shift: false, show: 'J', does: 'Play slower (0.5x, 1x, 2x)', action: 'slower', group: 'Playback' },
  { key: 'k', shift: false, show: 'K', does: 'Pause', action: 'pause', group: 'Playback' },
  { key: 'l', shift: false, show: 'L', does: 'Play faster (0.5x, 1x, 2x)', action: 'faster', group: 'Playback' },
  { key: '[', show: '[', does: 'Previous segment boundary', action: 'prevBoundary', group: 'Playback' },
  { key: ']', show: ']', does: 'Next segment boundary', action: 'nextBoundary', group: 'Playback' },
  { key: 'n', shift: false, show: 'N', does: 'Next run', action: 'nextRun', group: 'Runs' },
  { key: 'p', shift: false, show: 'P', does: 'Previous run', action: 'prevRun', group: 'Runs' },
  { key: 's', shift: false, show: 'S', does: 'Mark Success', action: 'success', group: 'Labels' },
  { key: 'f', shift: false, show: 'F', does: 'Mark Fail', action: 'fail', group: 'Labels' },
  { key: 'e', shift: false, show: 'E', does: 'Open or close the segment editor', action: 'edit', group: 'Labels' },
  { key: 'z', shift: false, mod: true, show: 'Ctrl Z', does: 'Undo the last edit', action: 'undo', group: 'Labels' },
  { key: 'z', shift: true, mod: true, show: 'Ctrl Shift Z', does: 'Redo', action: 'redo', group: 'Labels' },
  { key: 'c', shift: false, show: 'C', does: 'Confirm the proposed labels', action: 'confirm', group: 'Labels' },
  { key: '1', shift: false, show: '1', does: 'Quality 1 of 5', action: 'quality1', group: 'Labels' },
  { key: '2', shift: false, show: '2', does: 'Quality 2 of 5', action: 'quality2', group: 'Labels' },
  { key: '3', shift: false, show: '3', does: 'Quality 3 of 5', action: 'quality3', group: 'Labels' },
  { key: '4', shift: false, show: '4', does: 'Quality 4 of 5', action: 'quality4', group: 'Labels' },
  { key: '5', shift: false, show: '5', does: 'Quality 5 of 5', action: 'quality5', group: 'Labels' },
  { key: '0', shift: false, show: '0', does: 'Clear the quality', action: 'quality0', group: 'Labels' },
  { key: 'u', shift: false, show: 'U', does: 'Next unlabelled run', action: 'nextUnlabelled', group: 'Runs' },
  { key: 'x', shift: false, show: 'X', does: 'Add the open run to the selection, or take it out', action: 'select', group: 'Runs' },
  { key: '?', show: '?', does: 'Show or hide this sheet', action: 'sheet', group: 'Help' },
];

export interface KeyPress {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/** The shortcut a key press means, if any. Alt never takes part, and a letter with Cmd or Ctrl is the browser's unless the table says so. */
export function shortcutFor(press: KeyPress): Shortcut | undefined {
  if (press.altKey) return undefined;
  const key = press.key.toLowerCase();
  const mod = press.metaKey || press.ctrlKey;
  return SHORTCUTS.find((s) => s.key === key && !!s.mod === mod && (s.shift === undefined || s.shift === press.shiftKey));
}
