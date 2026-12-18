'use client';

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ApiAbSession } from '@/lib/contract';
import {
  abCard, buildReport, compareCard, compareChoices, failuresCard, outcomesCard, pname, progressCard, renderPdf, rescuesCard, smoothCard, stationsCard,
  type Block, type Card, type CardId, type Pack, type Varies,
} from '@/lib/domain';
import { activeTask, reviewHash, subtaskNames, useAppState, useDispatch } from '@/lib/store';
import { useSmoothness } from './smooth';
import { useStationResults } from './stations';

type TabId = CardId | 'viewer';
const TABS: { id: TabId; label: string }[] = [
  { id: 'outcomes', label: 'Outcomes' },
  { id: 'progress', label: 'Progress' },
  { id: 'rescues', label: 'Rescues' },
  { id: 'failures', label: 'Failures' },
  { id: 'compare', label: 'Compare' },
  { id: 'ab', label: 'A/B' },
  { id: 'smooth', label: 'Smoothness' },
  { id: 'stations', label: 'Stations' },
  { id: 'viewer', label: 'Open in Rerun' },
];

const GROUP: Record<Varies, string> = { planner: 'Same model, other planner', model: 'Same planner, other model', batch: 'Same model and planner, other batch', both: 'Model and planner both differ' };

/** The range bar of the Success rate card, for any share with a range. */
function RangeBar({ low, high, at }: { low: number; high: number; at: number }) {
  return (
    <div className="ci" aria-hidden="true">
      <div className="track"></div>
      <div className="rng" style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }}></div>
      <div className="pt" style={{ left: `${at * 100}%` }}></div>
    </div>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'rate':
      return (
        <div className="xrow" data-block="rate">
          <span className="xlab">{block.label}</span>
          <span className="mono xval">{block.text}</span>
          <RangeBar low={block.low} high={block.high} at={block.rate} />
        </div>
      );
    case 'dist': {
      const s = block.summary;
      const span = s.max - s.min || 1;
      return (
        <div className="xrow" data-block="dist">
          <span className="xlab">{block.label}</span>
          <span className="mono xval">{block.text}</span>
          <RangeBar low={(s.q1 - s.min) / span} high={(s.q3 - s.min) / span} at={(s.median - s.min) / span} />
        </div>
      );
    }
    case 'line':
      return (
        <p className={`xline${block.tone ? ` ${block.tone}` : ''}${block.tone === 'muted' ? ' muted' : ''}`} data-block="line">
          {block.text}
        </p>
      );
    case 'table':
      return (
        <table className="xfail xtable" data-block="table">
          <caption>{block.caption}</caption>
          <thead>
            <tr>
              {block.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => {
                  const link = j === row.length - 1 ? block.links?.[i] : null;
                  const swatch = j === 0 ? block.swatches?.[i] : null;
                  return (
                    <td key={j} className={j ? 'mono' : undefined}>
                      {swatch != null ? (
                        <span className="tcell">
                          <i className={`sw t${swatch % 8}`}></i>
                          {cell}
                        </span>
                      ) : link ? (
                        <a href={link}>{cell}</a>
                      ) : (
                        cell
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
}

const CardView = ({ card }: { card: Card }) => card.blocks.map((block, i) => <BlockView key={i} block={block} />);

function Copy({ id, text }: { id: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="xcmd">
      <code className="mono" id={id}>
        {text}
      </code>
      <button type="button" className="chip" data-copy={id} onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** B13. The command that opens one run of a LeRobot dataset in Rerun, and the same for Foxglove. Nothing is embedded. */
function Viewer({ pack }: { pack: Pack }) {
  const [pick, setPick] = useState<number | null>(null);
  const [typed, setTyped] = useState<{ repo?: string; episode?: string }>({});
  const run = pack.runs.find((r) => r.e === pick) ?? pack.runs[0];
  const source = run?.review?.source;
  const repo = (typed.repo ?? source?.dataset ?? '').trim();
  const episode = typed.episode ?? String(source?.episode ?? run?.e ?? 0);
  const valid = /^[\w.-]+\/[\w.-]+$/.test(repo) && /^\d+$/.test(episode);
  const command = `lerobot-dataset-viz --repo-id ${repo} --episode-index ${episode}`;
  return (
    <>
      <p className="xline muted">Rerun and Foxglove open one episode of a LeRobot dataset. AfterShock shows the command; the viewer runs on your machine.</p>
      <div className="xctl">
        <label htmlFor="xvrun">Run</label>
        <select
          id="xvrun"
          value={run?.e ?? ''}
          onChange={(e) => {
            setPick(Number(e.target.value));
            setTyped({});
          }}
        >
          {pack.runs.map((r) => (
            <option key={r.e} value={r.e}>
              {r.name ?? `#${r.e}`}
            </option>
          ))}
        </select>
        <label htmlFor="xvrepo">Dataset repo id</label>
        <input id="xvrepo" className="mono" value={typed.repo ?? source?.dataset ?? ''} onChange={(e) => setTyped((t) => ({ ...t, repo: e.target.value }))} spellCheck={false} autoComplete="off" />
        <label htmlFor="xvep">Episode</label>
        <input id="xvep" className="mono" inputMode="numeric" value={episode} onChange={(e) => setTyped((t) => ({ ...t, episode: e.target.value }))} />
      </div>
      <p className="xline" id="xvnote">
        {source
          ? `This run was imported from ${source.dataset}, episode ${source.episode}.`
          : 'This run did not come from a Hub dataset. Export the model run as a LeRobot dataset from the pack menu on Review, then type the repo id it was pushed to and the episode number there.'}
      </p>
      {valid ? (
        <>
          <p className="xlab">Rerun</p>
          <Copy id="xvrerun" text={command} />
          <p className="xlab">Foxglove</p>
          <Copy id="xvfox" text={`${command} --display-mode foxglove`} />
        </>
      ) : (
        <p className="xline strong" id="xvneed">
          The command needs a repo id like owner/name and a whole episode number.
        </p>
      )}
    </>
  );
}

/**
 * Results v2: everything Results says beyond the prototype's two cards, in one box of a fixed height under them.
 * Each tab draws one card of lib/domain/results-view.ts; the export prints the same cards.
 */
export function More({ sel, sessions }: { sel: number; sessions: ApiAbSession[] | null }) {
  const packs = useAppState((s) => s.packs);
  const tasks = useAppState((s) => s.tasks);
  const crit = useAppState((s) => s.crit);
  const dispatch = useDispatch();
  const pack = packs[sel];
  const subtasks = subtaskNames(tasks);
  const [tab, setTab] = useState<TabId>('outcomes');
  const [examples, setExamples] = useState(false);
  const [picked, setPicked] = useState<{ sel: number; other: number } | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const choices = compareChoices(packs, sel, examples);
  const other = picked?.sel === sel && choices.some((c) => c.pack === picked.other) ? picked.other : (choices[0]?.pack ?? null);
  const smooth = useSmoothness(tab === 'smooth', pack.id, pack.runs);
  const stations = useStationResults(tab === 'stations', packs);

  const cards = useMemo(
    (): Record<CardId, Card> => ({
      outcomes: outcomesCard(pack),
      progress: progressCard(pack, subtasks),
      rescues: rescuesCard(pack, packs, subtasks),
      failures: failuresCard(pack, subtasks, reviewHash),
      compare: compareCard(packs, sel, other, examples),
      ab: abCard(pack, sessions ?? []),
      smooth: smoothCard(pack, smooth),
      stations: stationsCard(pack, stations.rows, stations.failed),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- subtasks is derived from tasks
    [packs, sel, tasks, other, examples, sessions, smooth, stations],
  );

  const onKey = (ev: KeyboardEvent) => {
    const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
    const to = ev.key === 'Home' ? 0 : ev.key === 'End' ? TABS.length - 1 : step ? (TABS.findIndex((t) => t.id === tab) + step + TABS.length) % TABS.length : -1;
    if (to < 0) return;
    ev.preventDefault();
    setTab(TABS[to].id);
    tabRefs.current[TABS[to].id]?.focus();
  };

  const exportReport = () => {
    const shown = (Object.keys(cards) as CardId[]).filter((id) => (id === 'smooth' ? smooth !== null : id === 'stations' ? stations.rows !== null : id === 'compare' ? other !== null : true)).map((id) => cards[id]);
    const now = new Date();
    const made = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const pdf = renderPdf(buildReport({ pack, cards: shown, subtasks, crit, task: activeTask(tasks).name, origin: location.origin, made }));
    const url = URL.createObjectURL(new Blob([pdf.buffer as ArrayBuffer], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `aftershock-report-${pname(pack).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.pdf`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="xmore" id="xmore">
      <div className="xtabs">
        <div className="xtablist" role="tablist" aria-label="More results" onKeyDown={onKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              type="button"
              role="tab"
              className="xtab"
              id={`xtab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="xpanel"
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="chip" id="xexport" title="A one-page PDF of this model run: criteria, every rate with its range, the comparison, A/B sessions and the failure table" onClick={exportReport}>
          Export report
        </button>
      </div>
      <div className="xpanel" id="xpanel" role="tabpanel" aria-labelledby={`xtab-${tab}`} tabIndex={0} data-tab={tab}>
        {tab === 'outcomes' && (
          <label className="xcheck" htmlFor="xsetup">
            <input id="xsetup" type="checkbox" checked={!!pack.sameSetup} onChange={(e) => dispatch({ type: 'results/setSameSetup', pack: sel, sameSetup: e.target.checked })} />
            Same setup for every run of this batch
          </label>
        )}
        {tab === 'compare' && (
          <div className="xctl">
            <label htmlFor="xcmp">Compare with</label>
            <select id="xcmp" value={other ?? ''} disabled={!choices.length} onChange={(e) => setPicked({ sel, other: Number(e.target.value) })}>
              {!choices.length && <option value="">No other model run</option>}
              {(Object.keys(GROUP) as Varies[])
                .filter((v) => choices.some((c) => c.varies === v))
                .map((v) => (
                  <optgroup key={v} label={GROUP[v]}>
                    {choices
                      .filter((c) => c.varies === v)
                      .map((c) => (
                        <option key={c.pack} value={c.pack}>
                          {c.label}
                        </option>
                      ))}
                  </optgroup>
                ))}
            </select>
            <label className="xcheck" htmlFor="xexamples">
              <input id="xexamples" type="checkbox" checked={examples} onChange={(e) => setExamples(e.target.checked)} />
              Include example model runs
            </label>
          </div>
        )}
        {tab === 'viewer' ? <Viewer pack={pack} /> : <CardView card={cards[tab]} />}
      </div>
    </div>
  );
}
