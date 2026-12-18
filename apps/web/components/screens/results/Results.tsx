'use client';

import { Fragment } from 'react';
import { isReplay, type ApiTrainJob } from '@/lib/contract';
import {
  capitalize, failureTable, lineageLines, packRate, percent, pname, receipt, receiptLine, resultsOrder, runsLabel, successCard, validationLine,
  type DemoPack, type Pack, type Run,
} from '@/lib/domain';
import { subtaskNames, useAppState, useDispatch, useRoute } from '@/lib/store';
import { useAbSessions } from '../../ab';
import { useTrainQueue } from '../train/queue';
import { More } from './More';

/** B5. How many runs of a pack are recordings played back by a runner in replay mode. */
const replayCount = (runs: readonly Run[]) => runs.filter(isReplay).length;

const Caret = () => (
  <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const ReceiptIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    <path d="M3.5 1.5h9v13l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1z" />
    <path d="M6 5h4M6 7.5h4M6 10h2.5" strokeLinecap="round" />
  </svg>
);

function PackList({ packs, sel, open }: { packs: Pack[]; sel: number; open: number[] }) {
  const dispatch = useDispatch();
  return resultsOrder(packs).map((i, row) => {
    const p = packs[i];
    const rs = p.runs;
    const isOpen = open.includes(i);
    // B6. A rate is never a bare percent: the count sits under it and the range is drawn under that.
    const rate = p.pending ? null : packRate(rs);
    return (
      <Fragment key={i}>
        <div className={`xpack ${i === sel ? 'on' : ''}`}>
          <button
            type="button"
            className="xhead"
            data-xp={i}
            onClick={() => {
              dispatch({ type: 'results/select', pack: i });
              scrollTo(0, 0);
            }}
          >
            <span className="pk">
              <b>{pname(p)}</b>
              <small className="muted">{(p.pending ? 'Not run yet' : `${p.day} · ${runsLabel(rs.length)}`) + (p.ex ? ' · example' : '') + (replayCount(rs) ? ' · REPLAY' : '')}</small>
            </span>
            {rate && (
              <span className="mono xrate" id={`xrate${row}`} title={`${rate.k} of ${rate.n} runs succeeded on their own · 95% range ${percent(rate.low)} to ${percent(rate.high)}%`}>
                <b>{`${percent(rate.rate)}%`}</b>
                <span className="xn">{`${rate.k}/${rate.n}`}</span>
                <i className="xmini" aria-hidden="true">
                  <i style={{ left: `${rate.low * 100}%`, width: `${(rate.high - rate.low) * 100}%` }}></i>
                </i>
                <span className="sr">{`, 95% range ${percent(rate.low)} to ${percent(rate.high)}%`}</span>
              </span>
            )}
          </button>
          {rs.length > 0 && (
            <button type="button" className="dx" data-xo={i} aria-expanded={isOpen} aria-label="Show runs" onClick={() => dispatch({ type: 'results/toggleOpen', pack: i })}>
              <Caret />
            </button>
          )}
        </div>
        {isOpen &&
          rs.map((r) => (
            <button key={r.e} className="run" data-xr={`${i}:${r.e}`} type="button" title="Open in Review" onClick={() => dispatch({ type: 'results/openRun', pack: i, run: r.e })}>
              <span className={`dot ${r.o}`}></span>
              <span className={`nm muted${r.name ? '' : ' mono'}`}>{r.name ? r.name : `#${r.e}`}</span>
              <span className="bar">
                {r.s.map(([m, , len], j) => (
                  <i key={j} className={m} style={{ width: `${(len / r.n) * 100}%` }}></i>
                ))}
              </span>
              <span className="t mono muted">{r.t}</span>
            </button>
          ))}
      </Fragment>
    );
  });
}

function ReceiptCard({ p, packs, demos, job }: { p: Pack; packs: Pack[]; demos: DemoPack[]; job: ApiTrainJob | undefined }) {
  const rc = receipt(p, packs, demos);
  const lines: [string, string][] = [
    ['Base model', rc.base],
    ['Training', rc.training],
    ['Recipe', rc.recipe],
    ['Prompts', rc.prompts],
  ];
  if (rc.planner) lines.unshift(['Planner', rc.planner]);
  return (
    <div className="rcpt" id="rcpt">
      {lines.map(([label, value]) => (
        <div className="rr" key={label}>
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
      <hr />
      <div className="rs">Data</div>
      {rc.sources.map((x, i) => (
        <div className="rsrc" key={i}>
          <div className="rr">
            <span>
              {`${x.name} · ${x.day}` + (x.ex ? ' ' : '')}
              {x.ex && <span className="tag">example</span>}
            </span>
            <b>{x.count}</b>
          </div>
          <div className="rr">
            <span className="rids mono">{x.idsLine}</span>
            <b className="mono muted">{x.frames}</b>
          </div>
        </div>
      ))}
      <hr />
      <div className="rr rtot">
        <span>Total</span>
        <b>{rc.total}</b>
      </div>
      {/* B4. A model a runner trained says which round it is, what built it and how it validated. */}
      {job && (
        <div className="rlin" id="rlineage">
          <hr />
          <div className="rs">Lineage</div>
          {lineageLines(job).map((line) => (
            <p key={line}>{line}</p>
          ))}
          {job.state === 'done' && <p>{validationLine(job)}</p>}
          <p className="muted">{receiptLine(job)}</p>
        </div>
      )}
    </div>
  );
}

function Score({ runs, subtasks }: { runs: Run[]; subtasks: string[] }) {
  if (!runs.length) return <div className="xcard muted">Run a batch with this model to see its success rate.</div>;
  const card = successCard(runs);
  if (!card) return <div className="xcard muted">Every run of this model run was aborted, so there is no success rate.</div>;
  const replays = replayCount(runs);
  const [a, b] = card.range;
  const { failed, rows } = failureTable(runs, subtasks);
  return (
    <>
      <div className="xcard">
        <h4>Success rate</h4>
        <div className="xbig">
          <b>{`${card.percent}%`}</b>
          <span className="mono muted">{`${card.k} of ${card.n} runs`}</span>
        </div>
        <div className="ci">
          <div className="track"></div>
          <div className="rng" style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%` }}></div>
          <div className="pt" style={{ left: `${(card.k / card.n) * 100}%` }}></div>
        </div>
        <p className="muted xnote">{card.note}</p>
        {replays > 0 && (
          <p className="xnote xreplay" id="xreplay">
            {`REPLAY: ${replays} of these ${runs.length} runs ${replays === 1 ? 'is a recording' : 'are recordings'} played back by a runner, not rollouts of this model. Their outcomes were marked by a person and are not this model's performance.`}
          </p>
        )}
      </div>
      <div className="xcard">
        <h4>
          {'Failure analysis '}
          <span className="muted mono">{`${failed} failed`}</span>
        </h4>
        {failed ? (
          <table className="xfail">
            <thead>
              <tr>
                <th>Subtask</th>
                <th>Reason</th>
                <th className="num">Runs</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.subtask}:${row.reason}`}>
                  <td>
                    {row.first && (
                      <span className="tcell">
                        <i className={`sw t${row.swatch}`}></i>
                        {capitalize(row.subtask)}
                      </span>
                    )}
                  </td>
                  <td>{row.reason}</td>
                  <td className="num mono">
                    <span className="xbar" style={{ width: `${(row.count / failed) * 60}px` }}></span>
                    {row.count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted xnote">No failures.</p>
        )}
      </div>
    </>
  );
}

/** Results of a station with no model run yet says what will show here. */
export function Results() {
  const none = useAppState((s) => s.packs.length === 0);
  const route = useRoute();
  if (!none) return <ResultsOfPacks />;
  return (
    <section className="view" id="v-results" hidden={route !== 'results'}>
      <div className="none" id="xnone">
        <b>No model runs on this station yet</b>
        <p>
          Run a batch with a model on <a href="#run">Run</a> to see its success rate here, with the count and the range.
        </p>
      </div>
    </section>
  );
}

function ResultsOfPacks() {
  const route = useRoute();
  const packs = useAppState((s) => s.packs);
  const demos = useAppState((s) => s.train.demos);
  const results = useAppState((s) => s.results);
  const tasks = useAppState((s) => s.tasks);
  const dispatch = useDispatch();
  const p = packs[results.sel];
  const queue = useTrainQueue(route === 'results', packs.filter((x) => x.pending).length);
  const job = queue.jobs.find((j) => j.model === p.model);
  const ab = useAbSessions(route === 'results');
  return (
    <section className={results.detail ? 'view detail' : 'view'} id="v-results" hidden={route !== 'results'}>
      <div className="list" id="xlist">
        <PackList packs={packs} sel={results.sel} open={results.open} />
      </div>
      <div className="stage">
        <div className="xtop">
          <button className="back" id="xback" type="button" onClick={() => dispatch({ type: 'results/setDetail', detail: false })}>
            ‹ Model runs
          </button>
        </div>
        <div className="xstage" id="xstage">
          <div className="rhead">
            <span className="dtag">Model run</span>
            <b>{pname(p)}</b>
            <button type="button" className="rbtn" id="rbtn" aria-expanded={results.receiptOpen} aria-label="Training receipt" title="Training receipt" onClick={() => dispatch({ type: 'results/toggleReceipt' })}>
              <ReceiptIcon />
            </button>
            {p.ex && <span className="tag">example</span>}
            {replayCount(p.runs) > 0 && <span className="tag replay" id="xreplaytag">REPLAY</span>}
            <span className="mono muted">{p.pending ? 'Not run yet' : p.day}</span>
          </div>
          {results.receiptOpen && <ReceiptCard p={p} packs={packs} demos={demos} job={job} />}
          <Score runs={p.runs} subtasks={subtaskNames(tasks)} />
          {p.runs.length > 0 && <More key={p.id ?? results.sel} sel={results.sel} sessions={ab.sessions} />}
        </div>
      </div>
    </section>
  );
}
