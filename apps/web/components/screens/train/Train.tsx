'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import {
  CLOUD_OFF, DATA_KINDS, DEFAULT_SETUP, SOURCES, TRAIN_METHODS, WARN, modelOptionLabel, picked, pname, recipeCounts, recipeLine, sourceSummary, trainName, trainSummary, wireSetup,
  type DataKind, type Picked, type TrainSetup,
} from '@/lib/domain';
import { videoFile, pickCameras } from '@/lib/ingest';
import type { V1File } from '@/lib/server/ingest/contract';
import type { TrainEstimate } from '@/lib/server/repo/train';
import { SYNC_EVENT, useAppState, useDispatch, useRoute } from '@/lib/store';
import { JobCards } from './JobCards';
import { Setup } from './Setup';
import { useTrainQueue } from './queue';

/** Resolves once every change the page made has reached the server, so a question about the selection is asked of the saved one. */
const whenSaved = () =>
  new Promise<void>((resolve) => {
    if (document.documentElement.dataset.sync !== 'saving') return resolve();
    const done = (event: Event) => {
      if ((event as CustomEvent<boolean>).detail) return;
      document.removeEventListener(SYNC_EVENT, done);
      resolve();
    };
    document.addEventListener(SYNC_EVENT, done);
  });

const postJson = async <T,>(path: string, body: object): Promise<T | null> => {
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
};

/**
 * The server's estimate for the choice on the screen. `body` is the request; the question is asked again whenever `key` changes,
 * one request at a time, and only after the selection it is about has been saved. Null while there is no question or no answer yet.
 */
function useEstimate(key: string | null, body: object): TrainEstimate | null {
  const [answer, setAnswer] = useState<{ key: string; estimate: TrainEstimate } | null>(null);
  const wanted = useRef<{ key: string; body: object } | null>(null);
  const asking = useRef(false);
  useEffect(() => {
    wanted.current = key === null ? null : { key, body };
    if (asking.current) return;
    const ask = async () => {
      asking.current = true;
      try {
        while (wanted.current !== null) {
          const asked = wanted.current;
          await whenSaved();
          // The choice moved on during the save: what is saved now is not what this question was about.
          if (wanted.current !== asked) continue;
          const estimate = await postJson<TrainEstimate>('/api/train/estimate', asked.body);
          if (estimate) setAnswer({ key: asked.key, estimate });
          if (wanted.current?.key === asked.key) break;
        }
      } finally {
        asking.current = false;
      }
    };
    void ask();
    // `body` is the same request whenever `key` is the same string.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return answer && answer.key === key ? answer.estimate : null;
}

/** B16. Whether recovery segments go into a pack is this station's setting; the Train screen reads and changes it. */
function useIncludeRecovery(active: boolean): [boolean | null, (on: boolean) => void] {
  const [include, setInclude] = useState<boolean | null>(null);
  useEffect(() => {
    if (!active || include !== null) return;
    let current = true;
    fetch('/api/train/options')
      .then((response) => (response.ok ? (response.json() as Promise<{ includeRecovery: boolean }>) : null))
      .then((options) => current && options && setInclude(options.includeRecovery))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [active, include]);
  const change = (on: boolean) => {
    setInclude(on);
    void postJson('/api/train/options', { id: crypto.randomUUID(), includeRecovery: on });
  };
  return [include, change];
}

/** B8. A still of a run that has stored video, asked for when its row is first shown. */
function Thumb({ runId }: { runId: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    fetch(`/api/runs/${runId}/files`)
      .then((response) => (response.ok ? (response.json() as Promise<{ files: V1File[] }>) : { files: [] as V1File[] }))
      .then(({ files }) => {
        const cameras = files.filter((f) => f.name.startsWith('videos/')).map((f) => f.name.slice('videos/'.length, -'.mp4'.length));
        if (!current || !cameras.length) return;
        const url = files.find((f) => f.name === videoFile(pickCameras(cameras).top))?.url;
        if (url) setSrc(`${url}#t=0.5`);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [runId]);
  return <video className="dthumb" src={src ?? undefined} muted playsInline preload="metadata" aria-hidden="true" tabIndex={-1} />;
}

const Caret = () => (
  <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

function DataCard({ kind, q, open }: { kind: DataKind; q: Picked; open: string[] }) {
  const dispatch = useDispatch();
  const isOpen = open.includes(kind);
  const toggle = (key: string) => dispatch({ type: 'train/toggleOpen', key });
  return (
    <div className={`dsrc ${q.eps ? 'on' : ''}`}>
      <button type="button" className="dhead" data-open={kind} aria-expanded={isOpen} onClick={() => toggle(kind)}>
        <b>
          {kind === 'rec' ? `${SOURCES[kind].name} ` : SOURCES[kind].name}
          {kind === 'rec' && <span className="dtag">DAgger</span>}
        </b>
        <span className="muted mono">{sourceSummary(kind, q)}</span>
        <span className="grow"></span>
        <Caret />
      </button>
      {isOpen && (
        <div className="dbody">
          {q.rows.map((x, i) => {
            const total = x.runs.length;
            const on = x.runs.filter((r) => r.tr).length;
            const mixed = on > 0 && on < total;
            const packKey = kind + i;
            const packOpen = open.includes(packKey);
            return (
              <Fragment key={i}>
                <div className="dpack">
                  <label>
                    <input
                      type="checkbox"
                      data-pk={`${kind}:${i}`}
                      data-mixed={mixed ? '1' : undefined}
                      checked={on > 0 && on === total}
                      disabled={!total}
                      ref={(el) => {
                        if (el) el.indeterminate = mixed;
                      }}
                      onChange={(ev) => dispatch({ type: 'train/pickPack', kind, row: i, on: ev.target.checked })}
                    />
                    <span>
                      {`${pname(x.label)} `}
                      <span className="muted">{`· ${x.label.day}`}</span>
                      {x.label.ex && ' '}
                      {x.label.ex && <span className="tag">example</span>}
                    </span>
                  </label>
                  <span className="muted mono" data-demos={kind === 'rec' && total > 0 && x.runs.every((r) => r.demo) ? '' : undefined}>
                    {!total ? 'no rescues' : kind === 'rec' && x.runs.every((r) => r.demo) ? `${on}/${total} demos` : `${on}/${total}`}
                  </span>
                  {total > 0 && (
                    <button type="button" className="dx" data-open={packKey} aria-expanded={packOpen} aria-label="Show runs" onClick={() => toggle(packKey)}>
                      <Caret />
                    </button>
                  )}
                </div>
                {packOpen && (
                  <div className="druns">
                    {x.runs.map((r) => (
                      <label key={r.e}>
                        <input
                          type="checkbox"
                          data-run={`${kind}:${i}:${r.e}`}
                          checked={r.tr}
                          onChange={(ev) => dispatch({ type: 'train/pickRun', kind, row: i, run: r.e, on: ev.target.checked })}
                        />
                        {r.video && r.id && <Thumb runId={r.id} />}
                        <span className="mono">{`#${r.e}`}</span>
                        <span className="muted mono">{`${r.frames} frames`}</span>
                      </label>
                    ))}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Train() {
  const route = useRoute();
  const packs = useAppState((s) => s.packs);
  const train = useAppState((s) => s.train);
  const dispatch = useDispatch();
  const { models, demos, base, method, open, made } = train;
  const q: Record<DataKind, Picked> = { teleop: picked('teleop', packs, demos), rec: picked('rec', packs, demos) };
  const warn = WARN[models[base].fam];
  const mix = recipeCounts(packs, demos);
  const active = route === 'train';
  const [setup, setSetup] = useState<TrainSetup>(DEFAULT_SETUP);
  const [includeRecovery, setIncludeRecovery] = useIncludeRecovery(active);
  const anyPicked = q.teleop.eps + q.rec.eps > 0;
  const wire = wireSetup(setup, includeRecovery ?? true);
  // The selection is part of the question, so ticking a run asks again; the server reads the ticks it has saved.
  const ticks = DATA_KINDS.map((k) => q[k].rows.map((x) => x.runs.filter((r) => r.tr).map((r) => r.e).join(',')).join(';')).join('|');
  const request = { base: models[base].name, method, ...wire };
  const estimate = useEstimate(active && anyPicked ? JSON.stringify({ request, ticks }) : null, request);
  // A job the server has answered for gives its Not run yet pack an id, which is the moment its card can be read.
  const filed = packs.filter((p) => p.pending && p.id).length;
  const queue = useTrainQueue(active, `${made}:${filed}`);
  const trainedBase = queue.jobs.find((job) => job.model === models[base]?.name && job.checkpoint);
  const baseNote = trainedBase
    ? `The checkpoint of ${trainedBase.model} is a folder on the machine that trained it${trainedBase.runner ? `, "${trainedBase.runner.name}"` : ''}. A job that starts from it can only run on that machine.`
    : null;
  const unsupported = estimate?.estimates.unsupported ?? null;
  const cloudOff = models[base].fam === CLOUD_OFF.family;
  return (
    <section className="view" id="v-train" hidden={route !== 'train'}>
      <div className="flow">
        <div>
          <h2>
            <label htmlFor="tbase">Start from</label>
          </h2>
          <select id="tbase" value={base} onChange={(ev) => dispatch({ type: 'train/setBase', base: Number(ev.target.value) })}>
            {models.map((m, i) => (
              <option key={i} value={i}>
                {modelOptionLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <h2>Data</h2>
          <div className="dlist" id="tdata">
            {DATA_KINDS.map((k) => (
              <DataCard key={k} kind={k} q={q[k]} open={open} />
            ))}
          </div>
          <p className="muted trec" id="trec">
            {recipeLine(mix.teleop, mix.rec)}
          </p>
        </div>
        <div>
          <h2>Training</h2>
          <div className="types two" id="tmeth">
            {TRAIN_METHODS.map((m) => {
              const cloud = cloudOff && m.id === CLOUD_OFF.method;
              return (
                <button key={m.id} className={`type ${method === m.id ? 'on' : ''}`} data-m={m.id} type="button" onClick={() => dispatch({ type: 'train/setMethod', method: m.id })}>
                  <b>{m.name}</b>
                  <small>{m.sub}</small>
                  {/* The prototype's sentence only sizes the box, so the card keeps its height; it is not text of the page. */}
                  {cloud && (
                    <small className="twarn cloud" id="tcloudnote" data-size={`⚠ ${warn[m.id]}`}>
                      <span>{`⚠ ${CLOUD_OFF.text}`}</span>
                    </small>
                  )}
                  {!cloud && warn[m.id] && <small className="twarn">{`⚠ ${warn[m.id]}`}</small>}
                  {method === m.id && unsupported && (
                    <small className="twarn" data-unsupported>
                      {`⚠ ${unsupported}`}
                    </small>
                  )}
                </button>
              );
            })}
            {cloudOff && (
              <button type="button" id="tcloud" className="tcloud" disabled title={CLOUD_OFF.title}>
                {CLOUD_OFF.button}
              </button>
            )}
          </div>
        </div>
        <div className="tout">
          <input
            id="tname"
            aria-label="New model name"
            spellCheck={false}
            value={train.name ?? trainName(models, base, method)}
            onChange={(ev) => dispatch({ type: 'train/setName', name: ev.target.value })}
          />
          <span className="muted mono" id="tsum">
            {trainSummary(packs, demos, setup.steps)}
          </span>
          <span className="grow"></span>
          <button className="btn primary big" id="create" type="button" disabled={!anyPicked} onClick={() => dispatch({ type: 'train/start', setup: wire })}>
            Train
          </button>
        </div>
        <div id="made">
          <JobCards made={made} queue={queue} />
        </div>
        <Setup setup={setup} onSetup={setSetup} includeRecovery={includeRecovery} onIncludeRecovery={setIncludeRecovery} estimate={estimate} picked={anyPicked} baseNote={baseNote} />
      </div>
    </section>
  );
}
