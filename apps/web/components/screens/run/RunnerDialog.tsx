'use client';

import { useEffect, useRef, useState } from 'react';
import { DEFAULT_RUNNER_ADDRESS, DRIVE_KEYS, driveCommands, isReplayRunner } from '@/lib/domain';
import { cleanAddress } from '@/lib/runner-link';
import { useOrigin } from '../../origin';
import type { Runner } from './useRunner';

/**
 * B5. Where this browser is linked to a runner: its address and session token, the jump threshold, and the keys.
 * The address and the token stay in this browser and go to the runner only.
 */
export function RunnerDialog({ open, onClose, runner, station }: { open: boolean; onClose: () => void; runner: Runner; station: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setAddress] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [threshold, setThreshold] = useState('');
  const { status, link } = runner;

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);
  const address = typed ?? link?.address ?? DEFAULT_RUNNER_ADDRESS;

  const commands = driveCommands(useOrigin(), station);
  const connected = status !== null;
  const shownThreshold = threshold === '' && status ? String(status.jump_threshold_deg) : threshold;

  return (
    <dialog className="sheet rdialog" id="rdialog" ref={dialog} aria-labelledby="rdialog-title" onClose={onClose}>
      <div className="sheet-head">
        <h2 id="rdialog-title">Runner</h2>
        <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="rdbody">
        <p id="rstate" role="status">
          {connected
            ? isReplayRunner(status)
              ? `Connected. ${status.replay_label ?? 'REPLAY'}. This is a recording played back, not a robot.`
              : `Connected to a ${status.robot_type ?? 'robot'} with ${status.cameras.length} camera${status.cameras.length === 1 ? '' : 's'}.`
            : link
              ? 'Not connected. The runner at the saved address does not answer.'
              : 'Not connected. Without a runner this screen plays the built-in demo and saves what you mark.'}
        </p>
        {runner.error && (
          <p className="rerror" id="rerror" role="alert">
            {runner.error}
          </p>
        )}
        {!connected && (
          <form
            className="rform"
            onSubmit={async (ev) => {
              ev.preventDefault();
              setBusy(true);
              const ok = await runner.connect({ address: cleanAddress(address), token: token.trim() });
              setBusy(false);
              if (ok) setToken('');
            }}
          >
            <label htmlFor="raddr">Runner address</label>
            <input id="raddr" value={address} spellCheck={false} autoComplete="off" onChange={(ev) => setAddress(ev.target.value)} />
            <label htmlFor="rtoken">Session token</label>
            <input id="rtoken" type="password" value={token} spellCheck={false} autoComplete="off" onChange={(ev) => setToken(ev.target.value)} />
            <button className="btn" id="rconnect" type="submit" disabled={busy || !address.trim() || !token.trim()}>
              Connect
            </button>
            <p className="muted">The address and the token are kept in this browser only and are sent to the runner only, never to AfterShock.</p>
          </form>
        )}
        {connected && (
          <div className="rform">
            <label htmlFor="rjump">Jump threshold, degrees</label>
            <span className="rjump">
              <input id="rjump" type="number" min={0.1} step={0.5} value={shownThreshold} onChange={(ev) => setThreshold(ev.target.value)} />
              <button
                className="btn"
                id="rjumpset"
                type="button"
                disabled={!(Number(shownThreshold) > 0) || Number(shownThreshold) === status.jump_threshold_deg}
                onClick={async () => {
                  if (await runner.setThreshold(Number(shownThreshold))) setThreshold('');
                }}
              >
                Set
              </button>
            </span>
            <p className="muted">A correction whose first command is further than this from where the arm was is flagged, and flagged corrections are left out of training packs by default.</p>
            <button className="btn" id="rdisconnect" type="button" onClick={runner.disconnect}>
              Disconnect and forget the token
            </button>
          </div>
        )}
        <details className="rhow" open={!connected}>
          <summary>Start a runner on this machine</summary>
          <p className="muted">A replay of recorded episodes, marked REPLAY everywhere:</p>
          <code className="jcmd mono">{commands.replay}</code>
          <p className="muted">An SO-101 with its leader arm:</p>
          <code className="jcmd mono">{commands.robot}</code>
          <p className="muted">It prints the address and a session token. Set AFTERSHOCK_URL and AFTERSHOCK_API_KEY for it so that each run is uploaded to Review.</p>
        </details>
        <table className="rkeys">
          <caption>Keys during a run</caption>
          <tbody>
            {DRIVE_KEYS.map((k) => (
              <tr key={k.keys}>
                <th scope="row">
                  <kbd>{k.keys}</kbd>
                </th>
                <td>{k.does}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </dialog>
  );
}
