import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARM_TEXT, armStateOf, parseArmCommand, canTakeOver, driveButtons, driveKey, drivePill, growSegs, jumpNotice, savedLine, syncLine, uploadTrouble, type DriveSeg, type DriveState } from '../../lib/domain';
import { cleanAddress, heldLink, readStatus, saveLink, sendCommand, streamUrl } from '../../lib/runner-link';

const STATES: DriveState[] = ['idle', 'running', 'paused', 'syncing', 'human', 'ended'];

describe('the Run screen against a runner', () => {
  it('shows the buttons that fit the state', () => {
    expect(STATES.map((s) => driveButtons(s, false))).toEqual([
      { run: 'Run', pause: null, take: null, mark: false },
      { run: 'Stop', pause: 'Pause', take: 'Take over', mark: false },
      { run: 'Stop', pause: 'Resume', take: 'Take over', mark: false },
      { run: 'Stop', pause: null, take: 'Cancel takeover', mark: false },
      { run: 'Stop', pause: null, take: 'Hand back', mark: false },
      { run: 'Run', pause: null, take: null, mark: false },
    ]);
    expect(driveButtons('paused', true)).toEqual({ run: 'Stop', pause: null, take: null, mark: true });
    expect(STATES.map((s) => drivePill(s).text)).toEqual(['Ready', 'Policy', 'Paused', 'Syncing', 'Human', 'Saved']);
  });

  it('names the arm state the station list shows for each state of the runner (SPEC B12)', () => {
    expect(STATES.map((s) => armStateOf(s, false))).toEqual(['idle', 'policy_running', 'needs_help', 'human_driving', 'human_driving', 'idle']);
    expect(STATES.map((s) => ARM_TEXT[armStateOf(s, false)])).toEqual(['idle', 'policy running', 'needs help', 'human driving', 'human driving', 'idle']);
    // A stopped run that waits for its outcome, and a runner that does not answer, leave the arm idle.
    expect(STATES.map((s) => armStateOf(s, true))).toEqual(['idle', 'idle', 'idle', 'idle', 'idle', 'idle']);
    expect(armStateOf(null, false)).toBe('idle');
    expect((['idle', 'policy_running', 'needs_help', 'human_driving'] as const).map(canTakeOver)).toEqual([false, true, true, false]);
  });

  it('reads a take-over command from the answer of the server, and anything else as no command (SPEC B12)', () => {
    expect(parseArmCommand({ command: { kind: 'takeover', id: '2026-11-25T10:00:00.000Z' } })).toEqual({ kind: 'takeover', id: '2026-11-25T10:00:00.000Z' });
    expect([{ command: null }, null, {}, { command: { kind: 'handback', id: 'a' } }, { command: { kind: 'takeover' } }, { command: { kind: 'takeover', id: '' } }, { reason: 'DATABASE_URL is not set' }].map(parseArmCommand)).toEqual([null, null, null, null, null, null, null]);
  });

  it('maps the keys of human-in-the-loop control, and leaves every other key to the browser', () => {
    const keys = (key: string, shift = false) => STATES.map((s) => driveKey(s, false, key, shift));
    expect(keys(' ')).toEqual([null, 'pause', 'pause', null, null, null]);
    expect(keys('Tab')).toEqual([null, null, 'takeover', 'handback', 'handback', null]);
    expect(keys('Tab', true)).toEqual([null, null, null, null, null, null]);
    expect(keys('Escape')).toEqual([null, 'stop', 'stop', 'stop', 'stop', null]);
    expect(keys('Enter')).toEqual([null, null, null, null, null, null]);
    // Once stopped, the keys are the browser's again: Enter presses the focused outcome.
    expect(['Tab', ' ', 'Escape', 'Enter'].map((k) => driveKey('paused', true, k, false))).toEqual([null, null, null, null]);
  });

  it('words the sync and the jump', () => {
    expect(syncLine({ progress: 0, joint_error_deg: null })).toBe('Moving the leader arm to the follower. You get control at 2° of joint error.');
    expect(syncLine({ progress: 0.5, joint_error_deg: 11.04 })).toBe('Joint error 11.0°. You get control at 2°.');
    const episode = (flags: boolean[]) => ({ id: null, t_frames: 90, driver: 'human' as const, task: null, source_ref: null, corrections: flags.map((flagged, i) => ({ start_frame: 10 * i, end_frame: 10 * i + 5, jump_deg: 12.34 + i, flagged })) });
    expect(jumpNotice({ jump_threshold_deg: 10, episode: episode([false]) })).toBeNull();
    expect(jumpNotice({ jump_threshold_deg: 10 })).toBeNull();
    expect(jumpNotice({ jump_threshold_deg: 10, episode: episode([true, false, true]) })).toBe(
      'Jump of 14.3° at the takeover, above the 10° threshold. This correction is flagged and left out of training packs by default.',
    );
  });

  it('grows the live bar with each status', () => {
    let segs: DriveSeg[] = [];
    for (const [frames, driver] of [[5, 'policy'], [40, 'policy'], [40, 'human'], [70, 'human'], [75, 'policy'], [90, 'policy']] as const) segs = growSegs(segs, frames, driver);
    expect(segs).toEqual([['b', 0, 40], ['e', 40, 30], ['b', 70, 20]]);
  });

  it('says where a saved run is', () => {
    expect(savedLine('success', true, { state: 'waiting' }, false)).toBe('Saved as success · REPLAY · waiting for the upload');
    expect(savedLine('failure', false, { state: 'uploaded' }, true)).toBe('Saved as failed · it is in Review');
    expect(savedLine('aborted', true, { state: 'refused', reason: 'The station has no camera named "up".' }, false)).toBe('Saved as aborted · REPLAY · AfterShock refused the upload');
    expect(savedLine('success', false, { state: 'off', reason: 'x' }, false)).toBe("Saved as success · kept on the runner's machine only");
    expect(uploadTrouble({ state: 'refused', reason: 'The station has no camera named "up".' })).toBe('The station has no camera named "up".');
    expect(uploadTrouble({ state: 'uploaded' })).toBeNull();
    expect(uploadTrouble(undefined)).toBeNull();
  });

  it('builds the runner addresses', () => {
    expect(['127.0.0.1:8642', ' http://127.0.0.1:8642/ ', 'https://box.local:9000'].map(cleanAddress)).toEqual(['http://127.0.0.1:8642', 'http://127.0.0.1:8642', 'https://box.local:9000']);
    expect(streamUrl({ address: 'http://127.0.0.1:8642', token: 'a b/c', station: 'so101-01' }, 'top cam')).toBe('http://127.0.0.1:8642/stream/top%20cam.mjpg?token=a%20b%2Fc');
  });
});

describe('the runner link is bound to the station it was made on (B5, B12)', () => {
  const stored = new Map<string, string>();
  const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
  const A = { address: 'http://127.0.0.1:8642', token: 'tok', station: 'so101-01' };
  const status = (station?: string) => ({ ...(station ? { station } : {}), mode: 'replay', robot_type: null, cameras: [], fps: 30, policy: { name: null, loaded: false }, state: 'running', jump_threshold_deg: 10 });
  const answering = (body: object, ok = true) => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status: ok ? 200 : 409 });
    });
    return calls;
  };
  afterEach(() => {
    stored.clear();
    vi.unstubAllGlobals();
  });

  it('is used on its own station only, and a link kept without a station is no link', () => {
    vi.stubGlobal('localStorage', storage);
    saveLink(A);
    expect(JSON.parse(stored.get('aftershock.runner')!)).toEqual(A);
    expect(heldLink('so101-01')).toEqual(A);
    expect(heldLink('so101-02')).toBeNull();
    expect(heldLink('')).toBeNull();
    stored.set('aftershock.runner', JSON.stringify({ address: A.address, token: A.token }));
    expect(heldLink('so101-01')).toBeNull();
    stored.set('aftershock.runner', JSON.stringify({ ...A, station: '' }));
    expect(heldLink('so101-01')).toBeNull();
    saveLink({ ...A, station: '' });
    expect(stored.has('aftershock.runner')).toBe(false);
  });

  it('names its station on every call, so the runner of another station refuses the command', async () => {
    const calls = answering(status('so101-01'));
    expect(await sendCommand(A, 'takeover')).toMatchObject({ ok: true });
    expect(calls[0].url).toBe('http://127.0.0.1:8642/takeover');
    expect(calls[0].init.headers).toMatchObject({ authorization: 'Bearer tok', 'X-AfterShock-Station': 'so101-01' });
  });

  it('takes nothing from a runner that drives another station, or that does not say which', async () => {
    answering(status('so101-02'));
    expect(await readStatus(A)).toEqual({ ok: false, reason: 'This runner drives so101-02, and this page works on so101-01. Start the runner of so101-01 with --station so101-01, or switch to so101-02 in the station list.' });
    answering(status());
    expect(await readStatus(A)).toEqual({ ok: false, reason: 'This runner does not say which station it drives. Update aftershock-runner and start it with --station so101-01.' });
    answering({ error: 'station', reason: 'This runner drives so101-02.', status: status('so101-02') }, false);
    expect(await sendCommand(A, 'takeover')).toMatchObject({ ok: false });
    expect(await sendCommand(A, 'takeover')).not.toHaveProperty('status');
  });
});
