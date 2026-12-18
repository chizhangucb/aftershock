import { describe, expect, it } from 'vitest';
import { extent, linePath, seriesOf } from '../../components/screens/review/frames';
import {
  SHORTCUTS, boundaries, boundaryFrom, frameAtTime, newPlayer, playerReducer, scrollToShow, shortcutFor, timeOfFrame, windowOf,
  type Player, type PlayerEvent,
} from '../../lib/domain';
import { createStore, initialState, parseLink, parseTheme, reviewHash, runsShown } from '../../lib/store';
import { callFor } from '../../lib/store/sync';

const after = (events: PlayerEvent[], from: Player = newPlayer('k', 685)) => events.reduce(playerReducer, from);
const press = (key: string, mods: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) =>
  shortcutFor({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods })?.action;

describe('the Review player', () => {
  it('starts paused on frame 0 at 1x', () => {
    expect(newPlayer('k', 685)).toEqual({ key: 'k', frames: 685, frame: 0, rate: 1, playback: { phase: 'paused' } });
  });

  it('plays, and pausing settles both cameras on the frame last shown', () => {
    const playing = after([{ type: 'toggle' }, { type: 'frame', frame: 12 }]);
    expect(playing).toMatchObject({ frame: 12, playback: { phase: 'playing' } });
    const pausing = playerReducer(playing, { type: 'toggle' });
    expect(pausing).toMatchObject({ frame: 12, playback: { phase: 'seeking', resume: false } });
    expect(playerReducer(pausing, { type: 'seeked' }).playback).toEqual({ phase: 'paused' });
  });

  it('a seek keeps playing if it was playing, a step always holds, and both stay inside the run', () => {
    expect(after([{ type: 'seek', frame: 343 }])).toMatchObject({ frame: 343, playback: { phase: 'seeking', resume: false } });
    expect(after([{ type: 'toggle' }, { type: 'seek', frame: 343 }, { type: 'seeked' }])).toMatchObject({ frame: 343, playback: { phase: 'playing' } });
    expect(after([{ type: 'toggle' }, { type: 'step', frames: 30 }, { type: 'seeked' }])).toMatchObject({ frame: 30, playback: { phase: 'paused' } });
    expect(after([{ type: 'step', frames: -1 }]).frame).toBe(0);
    expect(after([{ type: 'seek', frame: 9999 }]).frame).toBe(684);
    expect(after([{ type: 'seek', frame: 12.4 * 30 }]).frame).toBe(372);
  });

  it('J and L move through 0.5x, 1x and 2x and start playing; K pauses', () => {
    expect(after([{ type: 'faster' }])).toMatchObject({ rate: 2, playback: { phase: 'playing' } });
    expect(after([{ type: 'faster' }, { type: 'faster' }]).rate).toBe(2);
    expect(after([{ type: 'slower' }])).toMatchObject({ rate: 0.5, playback: { phase: 'playing' } });
    expect(after([{ type: 'slower' }, { type: 'slower' }, { type: 'faster' }]).rate).toBe(1);
    expect(after([{ type: 'faster' }, { type: 'pause' }, { type: 'seeked' }])).toMatchObject({ rate: 2, playback: { phase: 'paused' } });
    expect(after([{ type: 'nextRate' }, { type: 'nextRate' }])).toMatchObject({ rate: 0.5, playback: { phase: 'paused' } });
  });

  it('ignores frames reported while it is not playing, ends paused on the last frame, and plays again from the start', () => {
    expect(after([{ type: 'frame', frame: 50 }]).frame).toBe(0);
    expect(after([{ type: 'seek', frame: 100 }, { type: 'frame', frame: 3 }]).frame).toBe(100);
    const ended = after([{ type: 'toggle' }, { type: 'frame', frame: 680 }, { type: 'ended' }]);
    expect(ended).toMatchObject({ frame: 684, playback: { phase: 'paused' } });
    expect(playerReducer(ended, { type: 'toggle' })).toMatchObject({ frame: 0, playback: { phase: 'seeking', resume: true } });
  });

  it('maps frames to the middle of their time in a clip and back', () => {
    expect(timeOfFrame(0, 685, 685 / 30)).toBeCloseTo(0.5 / 30, 9);
    expect(timeOfFrame(343, 685, 685 / 30)).toBeCloseTo(343.5 / 30, 9);
    expect(frameAtTime(343.5 / 30, 685, 685 / 30)).toBe(343);
    expect(frameAtTime(343 / 30, 685, 685 / 30)).toBe(343);
    expect(frameAtTime(342.9 / 30, 685, 685 / 30)).toBe(342);
    expect(frameAtTime(99, 685, 685 / 30)).toBe(684);
    // The demo clip stretched over a run of 300 frames: frame 150 is the middle of the clip.
    expect(timeOfFrame(150, 300, 20)).toBeCloseTo(10.0333, 3);
    expect(frameAtTime(10.04, 300, 20)).toBe(150);
    // Before the clip's length is known it is taken to run at 30 fps.
    expect(timeOfFrame(30, 300, NaN)).toBeCloseTo(30.5 / 30, 9);
  });

  it('finds the segment boundary before and after a frame', () => {
    const cuts = boundaries([['b', 0, 428], ['e', 428, 685], ['reach', 0, 151], ['grasp', 151, 288], ['lift', 288, 452], ['hold', 452, 685]]);
    expect(cuts).toEqual([0, 151, 288, 428, 452, 685]);
    expect(boundaryFrom(cuts, 0, 1)).toBe(151);
    expect(boundaryFrom(cuts, 151, 1)).toBe(288);
    expect(boundaryFrom(cuts, 300, -1)).toBe(288);
    expect(boundaryFrom(cuts, 0, -1)).toBe(0);
    expect(boundaryFrom(cuts, 685, 1)).toBe(685);
  });
});

describe('the Review shortcuts', () => {
  it('is the exact set of SPEC B3 and B7', () => {
    expect(SHORTCUTS.map((s) => `${s.show}: ${s.action}`)).toEqual([
      'Space: playPause', '←: frameBack', '→: frameForward', 'Shift ←: secondBack', 'Shift →: secondForward', 'J: slower', 'K: pause', 'L: faster',
      '[: prevBoundary', ']: nextBoundary', 'N: nextRun', 'P: prevRun', 'S: success', 'F: fail', 'E: edit', 'Ctrl Z: undo', 'Ctrl Shift Z: redo',
      // B7 and the rest of B3: confirm, the 1 to 5 quality keys with 0 to clear, next unlabelled, and the selection.
      'C: confirm', '1: quality1', '2: quality2', '3: quality3', '4: quality4', '5: quality5', '0: quality0', 'U: nextUnlabelled', 'X: select', '?: sheet',
    ]);
  });

  it('looks a key press up by key, Shift and Cmd or Ctrl', () => {
    expect(press(' ')).toBe('playPause');
    expect(press('ArrowLeft')).toBe('frameBack');
    expect(press('ArrowLeft', { shiftKey: true })).toBe('secondBack');
    expect(press('ArrowRight', { shiftKey: true })).toBe('secondForward');
    expect(press('J')).toBe('slower');
    expect(press('?', { shiftKey: true })).toBe('sheet');
    expect(press('?')).toBe('sheet');
    expect(press('z', { metaKey: true })).toBe('undo');
    expect(press('z', { ctrlKey: true })).toBe('undo');
    expect(press('Z', { ctrlKey: true, shiftKey: true })).toBe('redo');
  });

  it('leaves the browser its own keys', () => {
    expect(press('z')).toBeUndefined();
    expect(press('s', { ctrlKey: true })).toBeUndefined();
    expect(press('f', { metaKey: true })).toBeUndefined();
    expect(press('n', { altKey: true })).toBeUndefined();
    expect(press('S', { shiftKey: true })).toBeUndefined();
    expect(press('Enter')).toBeUndefined();
  });
});

describe('links, theme and redo in the store', () => {
  it('reads a screen, a run and a time out of a hash', () => {
    expect(parseLink('')).toEqual({ route: 'review' });
    expect(parseLink('#train')).toEqual({ route: 'train' });
    expect(parseLink('#review/abc-1?t=12.4')).toEqual({ route: 'review', run: 'abc-1', t: 12.4 });
    expect(parseLink('#review/abc-1')).toEqual({ route: 'review', run: 'abc-1' });
    expect(parseLink('#review/abc-1?t=soon')).toEqual({ route: 'review', run: 'abc-1' });
    expect(parseLink('#review/abc-1?t=-3')).toEqual({ route: 'review', run: 'abc-1' });
    expect(parseLink('#results/abc-1?t=2')).toEqual({ route: 'results' });
    expect(parseLink('#nowhere')).toEqual({ route: null });
  });

  it('writes a hash whose time brings back the same frame', () => {
    expect(reviewHash('abc', 12.4)).toBe('#review/abc?t=12.4');
    expect(reviewHash('abc', 0)).toBe('#review/abc?t=0');
    expect(reviewHash('abc', 343 / 30)).toBe('#review/abc?t=11.43');
    for (const frame of [1, 31, 343, 372, 684]) expect(Math.round(parseLink(reviewHash('abc', frame / 30)).t! * 30)).toBe(frame);
  });

  const withIds = () => {
    const state = initialState();
    state.packs.forEach((p, i) => p.runs.forEach((r) => (r.id = `run-${i}-${r.e}`)));
    return createStore(state);
  };

  it('a link opens its run in its pack and asks for its time; an unknown run changes nothing', () => {
    const store = withIds();
    store.dispatch({ type: 'app/init', hash: '#review/run-0-7?t=3', search: '', storedMode: null, today: '2026-11-10' });
    expect(store.getState().review).toMatchObject({ pack: 0, cur: 7, detail: true, seek: { n: 1, t: 3 } });

    store.dispatch({ type: 'review/setFilter', filter: 'failed' });
    store.dispatch({ type: 'route/set', ...parseLink('#review/run-1-2?t=3') });
    expect(store.getState().review).toMatchObject({ pack: 1, cur: 2, filter: 'all', seek: { n: 2, t: 3 } });

    const before = store.getState().review;
    store.dispatch({ type: 'route/set', ...parseLink('#review/no-such-run?t=5') });
    expect(store.getState().review).toBe(before);
    expect(store.getState().route).toBe('review');
  });

  it('a link to a run the filter hides shows all runs', () => {
    const store = withIds();
    store.dispatch({ type: 'app/init', hash: '#review', search: '', storedMode: null, today: '2026-11-10' });
    store.dispatch({ type: 'review/setFilter', filter: 'failed' });
    // Run #0 of the seed succeeded.
    store.dispatch({ type: 'route/set', ...parseLink('#review/run-0-0') });
    expect(store.getState().review).toMatchObject({ cur: 0, filter: 'all' });
    expect(runsShown(store.getState().packs[0].runs, 'failed').map((r) => r.e)).toEqual([1, 10, 15, 16, 17, 24, 26, 28, 38]);
  });

  it('the theme starts from what the browser kept and falls back to system', () => {
    expect([parseTheme('dark'), parseTheme('light'), parseTheme('system'), parseTheme(null), parseTheme('sepia')]).toEqual(['dark', 'light', 'system', 'system', 'system']);
    const store = createStore();
    store.dispatch({ type: 'app/init', hash: '', search: '', storedMode: null, storedTheme: 'dark', today: '2026-11-10' });
    expect(store.getState().theme).toBe('dark');
    store.dispatch({ type: 'theme/set', theme: 'light' });
    expect(store.getState().theme).toBe('light');
  });

  it('redo asks the server for the open run, as undo does', () => {
    const state = withIds().getState();
    expect(callFor({ type: 'review/redo' }, state, state)).toEqual({ to: 'redo', run: { pack: 0, e: state.review.cur } });
    expect(callFor({ type: 'review/undo' }, state, state)).toEqual({ to: 'undo', run: { pack: 0, e: state.review.cur } });
  });
});

describe('the windowed run list', () => {
  it('draws a seeded pack whole and a long pack as a window around the view', () => {
    // 40 rows of 33.6 px in a 600 px view.
    expect(windowOf(40, 33.6, 0, 600)).toEqual({ start: 0, end: 40 });
    expect(windowOf(200, 33.6, 0, 600)).toEqual({ start: 0, end: 50 });
    expect(windowOf(200, 33.6, 3360, 600)).toEqual({ start: 70, end: 150 });
    expect(windowOf(200, 33.6, 6120, 600)).toEqual({ start: 150, end: 200 });
    // Not measured yet, which is also what the server renders.
    expect(windowOf(200, 0, 0, 0)).toEqual({ start: 0, end: 70 });
    expect(windowOf(12, 0, 0, 0)).toEqual({ start: 0, end: 12 });
    expect(windowOf(0, 33.6, 0, 600)).toEqual({ start: 0, end: 0 });
  });

  it('scrolls only as far as it takes to show a row', () => {
    expect(scrollToShow(3, 30, 0, 300)).toBeNull();
    expect(scrollToShow(9, 30, 0, 300)).toBeNull();
    expect(scrollToShow(10, 30, 0, 300)).toBe(30);
    expect(scrollToShow(31, 30, 0, 300)).toBe(660);
    expect(scrollToShow(2, 30, 660, 300)).toBe(60);
  });
});

describe('the frames table', () => {
  const rows = [
    { 'observation.state': [0, 1], action: [0.5, 1.5], policy_action: [0.5, 1.5] },
    { 'observation.state': [2, 3], action: [2.5, 3.5], policy_action: null },
    { 'observation.state': new Float32Array([4, 5]), action: [4.5, 5.5], policy_action: [4, 5] },
  ];

  it('becomes one line per joint, with a gap where the policy proposed nothing', () => {
    expect(seriesOf(rows)).toEqual({ frames: 3, state: [[0, 2, 4], [1, 3, 5]], action: [[0.5, 2.5, 4.5], [1.5, 3.5, 5.5]], policy: [[0.5, null, 4], [1.5, null, 5]] });
    expect(seriesOf([{ 'observation.state': [1], action: [2] }])).toEqual({ frames: 1, state: [[1]], action: [[2]], policy: [] });
  });

  it('draws a line across its box, breaks it at a gap and thins a run longer than the box is wide', () => {
    expect(linePath([0, 5, 10], [0, 10], 100, 50)).toBe('M0.0 50.0L50.0 25.0L100.0 0.0');
    expect(linePath([0, null, 10, 10], [0, 10], 90, 50)).toBe('M0.0 50.0M60.0 0.0L90.0 0.0');
    expect(linePath(Array.from({ length: 1000 }, (_, i) => i), [0, 999], 100, 10).split('L')).toHaveLength(100);
    expect(extent([[1, 2, null], [3, NaN]])).toEqual([0.88, 3.12]);
    expect(extent([[null]])).toEqual([0, 1]);
  });
});
