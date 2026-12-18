'use client';

import { useEffect, useRef, useState } from 'react';
import type { AbSide, ApiAbSession, ApiAbSlot } from '@/lib/contract';
import { abPairs, localToday, plannerOptions, subOK, type Pack, type PlannerSetup } from '@/lib/domain';

export const AB_OPTION = '__ab';

const OUTCOME = { autonomous_success: 'Success', completed_with_help: 'Success with help', failed: 'Fail', aborted: 'Aborted' } as const;
const sideName = (side: AbSide) => side.model + (side.planner ? ` + ${side.planner}` : '');

/** The slot the session runs next; null once every slot has its run. */
export const nextSlot = (session: ApiAbSession): ApiAbSlot | null => session.slots.find((x) => x.runId === null) ?? null;
export const sideOf = (session: ApiAbSession, slot: ApiAbSlot): AbSide => (slot.arm === 'A' ? session.a : session.b);
/** What the evaluator sees instead of a model name while a pair is open (B14). */
export const blindLine = (session: ApiAbSession, slot: ApiAbSlot) => `A/B · pair ${slot.pair + 1} of ${session.pairs} · run ${slot.position + 1} of 2`;

/** The pairs whose two runs are both labelled, with the names they ran under: only then does the screen say which was which. */
export function revealed(session: ApiAbSession): string[] {
  return abPairs(session)
    .filter((p) => p.a.outcome && p.b.outcome)
    .map((p) => {
      const first = p.order === 'AB' ? ([session.a, p.a] as const) : ([session.b, p.b] as const);
      const second = p.order === 'AB' ? ([session.b, p.b] as const) : ([session.a, p.a] as const);
      return `Pair ${p.pair + 1}: first ${sideName(first[0])}, ${OUTCOME[first[1].outcome!]} · second ${sideName(second[0])}, ${OUTCOME[second[1].outcome!]}`;
    });
}

export async function postJson<T>(path: string, body: object): Promise<{ ok: true; body: T } | { ok: false; reason: string }> {
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID(), ...body }) });
    const answer = (await response.json().catch(() => null)) as (T & { reason?: string }) | null;
    return response.ok && answer ? { ok: true, body: answer } : { ok: false, reason: answer?.reason ?? `The server answered ${response.status}.` };
  } catch {
    return { ok: false, reason: 'The server could not be reached.' };
  }
}

/** The picture a video element shows now, as a JPEG in base64; null while it has no frame. */
export function videoFrame(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')?.drawImage(video, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.7).split(',')[1] ?? null;
}

/** The frame a runner's camera picture shows now, as a JPEG in base64; null before its first frame, or when the runner did not allow the page to read it. */
export function imageFrame(image: HTMLImageElement | null): string | null {
  if (!image || !image.naturalWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  try {
    canvas.getContext('2d')?.drawImage(image, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.7).split(',')[1] ?? null;
  } catch {
    return null;
  }
}

interface Props {
  open: boolean;
  onClose: () => void;
  models: readonly string[];
  packs: readonly Pack[];
  planner: PlannerSetup;
  onStarted: (session: ApiAbSession) => void;
}

/**
 * B14. Where an A/B session is set up: two model and planner pairs, how many pairs of runs, and what the session keeps with it.
 * The server draws the order of each pair from the seed; the screen then follows it and shows no model name until a pair is done.
 */
export function AbDialog({ open, onClose, models, packs, planner, onStarted }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [a, setA] = useState<AbSide>({ model: models[0] ?? '', planner: '' });
  const [b, setB] = useState<AbSide>({ model: models[1] ?? models[0] ?? '', planner: '' });
  const [pairs, setPairs] = useState('5');
  const [seed, setSeed] = useState('');
  const [evaluator, setEvaluator] = useState('');
  const [lighting, setLighting] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  const same = a.model === b.model && a.planner === b.planner;
  const pairCount = Number(pairs);
  const seedNumber = seed.trim() === '' ? undefined : Number(seed);
  const valid = !same && Number.isInteger(pairCount) && pairCount >= 1 && pairCount <= 200 && evaluator.trim() !== '' && (seedNumber === undefined || (Number.isInteger(seedNumber) && seedNumber >= 0 && seedNumber <= 4294967295));

  const start = async () => {
    setBusy(true);
    const made = await postJson<{ session: ApiAbSession }>('/api/ab/sessions', { a, b, pairs: pairCount, ...(seedNumber === undefined ? {} : { seed: seedNumber }), evaluator: evaluator.trim(), lightingNote: lighting.trim(), date: localToday() });
    setBusy(false);
    if (!made.ok) return setError(made.reason);
    setError(null);
    onStarted(made.body.session);
    onClose();
  };

  const side = (letter: 'a' | 'b', value: AbSide, set: (side: AbSide) => void) => {
    const canPlan = subOK(value.model, packs);
    return (
      <fieldset className="abside">
        <legend>{`Model ${letter.toUpperCase()}`}</legend>
        <label className="sr" htmlFor={`ab${letter}model`}>{`Model ${letter.toUpperCase()}`}</label>
        <select id={`ab${letter}model`} value={value.model} onChange={(e) => set({ model: e.target.value, planner: subOK(e.target.value, packs) ? value.planner : '' })}>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <label className="sr" htmlFor={`ab${letter}planner`}>{`Planner ${letter.toUpperCase()}`}</label>
        <select id={`ab${letter}planner`} value={value.planner} disabled={!canPlan} onChange={(e) => set({ ...value, planner: e.target.value })}>
          {plannerOptions(planner).map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
      </fieldset>
    );
  };

  return (
    <dialog className="sheet rdialog" id="abdialog" ref={dialog} aria-labelledby="abdialog-title" onClose={onClose}>
      <div className="sheet-head">
        <h2 id="abdialog-title">A/B session</h2>
        <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="rdbody">
        <p>Two models run back to back on the same reset, pair after pair. The order inside each pair is drawn from a seed, and this screen shows no model name until both runs of a pair are marked.</p>
        <form
          className="rform abform"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !busy) void start();
          }}
        >
          {side('a', a, setA)}
          {side('b', b, setB)}
          <label htmlFor="abpairs">Pairs of runs</label>
          <input id="abpairs" inputMode="numeric" value={pairs} onChange={(e) => setPairs(e.target.value)} />
          <label htmlFor="abseed">Seed</label>
          <input id="abseed" inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} aria-describedby="abseedhelp" />
          <small className="muted" id="abseedhelp">
            A whole number. The same seed and pair count give the same order again. Leave it empty and the server draws one and keeps it.
          </small>
          <label htmlFor="abeval">Evaluator</label>
          <input id="abeval" value={evaluator} onChange={(e) => setEvaluator(e.target.value)} autoComplete="name" />
          <label htmlFor="ablight">Lighting note</label>
          <input id="ablight" value={lighting} onChange={(e) => setLighting(e.target.value)} />
          {same && (
            <p className="rerror" id="absame">
              A and B are the same model and planner, so there is nothing to compare.
            </p>
          )}
          {error && (
            <p className="rerror" id="aberror" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn primary" id="abstart" disabled={!valid || busy}>
            Start session
          </button>
        </form>
      </div>
    </dialog>
  );
}
