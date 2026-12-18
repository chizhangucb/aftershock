'use client';

import { useId } from 'react';
import { estimateLines, estimateSummary, type TrainSetup } from '@/lib/domain';
import type { TrainEstimate } from '@/lib/server/repo/train';

interface Field {
  key: keyof Pick<TrainSetup, 'steps' | 'batchSize' | 'holdoutFraction' | 'trimBeforeTakeoverS' | 'rescueWeight'>;
  label: string;
  min: number;
  max: number;
  step: number;
  whole: boolean;
  why: string;
}

const FIELDS: Field[] = [
  { key: 'steps', label: 'Steps', min: 1, max: 10_000_000, step: 1, whole: true, why: 'How many optimizer steps the runner trains for.' },
  { key: 'batchSize', label: 'Batch size', min: 1, max: 4096, step: 1, whole: true, why: 'Frames per step. A measured time only exists for a batch size a finished job used.' },
  { key: 'holdoutFraction', label: 'Held-out share of demos', min: 0, max: 0.9, step: 0.05, whole: false, why: 'This share of the demo episodes, the last ones, is never trained on. The validation number at the end is measured on them.' },
  {
    key: 'trimBeforeTakeoverS', label: 'Drop the seconds before each takeover', min: 0, max: 600, step: 0.5, whole: false,
    why: 'The policy was already going wrong just before a person stepped in. Dropping those policy-driven frames keeps the mistake out of the training data. 0 keeps every frame.',
  },
  {
    key: 'rescueWeight', label: 'Weight rescue frames ×', min: 0.1, max: 1000, step: 0.1, whole: false,
    why: 'Frames a person drove after taking over count this many times in the loss. Demonstrations and policy-driven frames count once. 1 treats every frame the same.',
  },
];

/**
 * B4 and B8. The estimate before Train and the data options, in one row that opens. Closed, it is one line of a fixed height.
 * `estimate` is null until the server has answered for the current choice; `asked` says whether a question is on its way.
 */
export function Setup({
  setup, onSetup, includeRecovery, onIncludeRecovery, estimate, picked, baseNote,
}: {
  setup: TrainSetup;
  onSetup: (next: TrainSetup) => void;
  includeRecovery: boolean | null;
  onIncludeRecovery: (on: boolean) => void;
  estimate: TrainEstimate | null;
  picked: boolean;
  baseNote: string | null;
}) {
  const id = useId();
  const lines = estimate ? estimateLines(estimate.estimates) : [];
  return (
    <details className="topts" id="topts">
      <summary>
        <b>Estimate and options</b>
        <span className="muted mono" id="testsum">
          {picked ? estimateSummary(estimate?.estimates ?? null) : 'Pick at least one run'}
        </span>
        <span className="grow"></span>
        <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </summary>
      <div className="tobody">
        <dl className="test" id="test">
          {lines.map((line) => (
            <div key={line.id} data-est={line.id}>
              <dt>{line.label}</dt>
              <dd>
                {line.value !== null && <b className="mono">{line.value}</b>}
                <span className={line.value === null ? undefined : 'muted'}>{line.reason}</span>
              </dd>
            </div>
          ))}
          {estimate?.estimates.unsupported && (
            <div data-est="unsupported">
              <dt>Backend</dt>
              <dd>{estimate.estimates.unsupported}</dd>
            </div>
          )}
          {estimate?.blockedReason && (
            <div data-est="blocked">
              <dt>Cannot start</dt>
              <dd>{estimate.blockedReason}</dd>
            </div>
          )}
          {baseNote && (
            <div data-est="base">
              <dt>Start from</dt>
              <dd>{baseNote}</dd>
            </div>
          )}
          {!lines.length && <p className="muted">{picked ? 'Asking the server for the estimate.' : 'Pick at least one run to see the estimate.'}</p>}
        </dl>
        <div className="tfields">
          {FIELDS.map((f) => (
            <label key={f.key} htmlFor={`${id}-${f.key}`}>
              <span>{f.label}</span>
              <input
                id={`${id}-${f.key}`}
                data-opt={f.key}
                type="number"
                inputMode={f.whole ? 'numeric' : 'decimal'}
                min={f.min}
                max={f.max}
                step={f.step}
                value={setup[f.key]}
                aria-describedby={`${id}-${f.key}-why`}
                onChange={(ev) => {
                  const n = f.whole ? Math.round(ev.target.valueAsNumber) : ev.target.valueAsNumber;
                  if (Number.isFinite(n) && n >= f.min && n <= f.max) onSetup({ ...setup, [f.key]: n });
                }}
              />
              <small className="muted" id={`${id}-${f.key}-why`}>
                {f.why}
              </small>
            </label>
          ))}
          <label className="tcheck">
            <input type="checkbox" data-opt="includeRecovery" checked={includeRecovery ?? true} disabled={includeRecovery === null} onChange={(ev) => onIncludeRecovery(ev.target.checked)} />
            <span>Include recovery segments</span>
            <small className="muted">The first part of a rescue, where the person brings the arm back to a state the policy knows. Off trains on the correction part only. Kept as this station&apos;s setting.</small>
          </label>
          <label className="tcheck">
            <input type="checkbox" data-opt="excludeFlagged" checked={setup.excludeFlagged} onChange={(ev) => onSetup({ ...setup, excludeFlagged: ev.target.checked })} />
            <span>Leave out corrections flagged for a jump</span>
            <small className="muted">A correction whose first command was further from the arm than the jump threshold teaches a jerk. On leaves its frames out.</small>
          </label>
        </div>
      </div>
    </details>
  );
}
