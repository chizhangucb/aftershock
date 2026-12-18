'use client';

import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FLAG_TEXT, OUTCOME_DOT, OUTCOME_TEXT, isUnlabelled, outcomeOf, pname, runsLabel, scrollToShow, windowOf, type Pack, type Run } from '@/lib/domain';
import type { BulkEdit } from '@/lib/server/contract';
import { runsShown, useDispatch, type AppState, type ReviewFilter } from '@/lib/store';
import { focusMenuButton, onMenuKey, useMenuFocus } from '../../menu';
import { DataMenu, type DataPanel } from './DataMenu';
import { Caret } from './Dropdown';

function PackLabel({ pack, menu }: { pack: Pack; menu?: boolean }) {
  return (
    <span className="pk">
      <b>
        {!menu && <span className="dtag">Model run</span>}
        {menu ? pname(pack) + (pack.ex ? ' ' : '') : ' ' + pname(pack)}
        {menu && pack.ex && <span className="tag">example</span>}
      </b>
      <small className="muted">{`${pack.day} · ${runsLabel(pack.runs.length)}`}</small>
    </span>
  );
}

const SegBar = ({ run }: { run: Run }) => run.s.map(([m, , len], i) => <i key={i} className={m} style={{ width: `${(len / run.n) * 100}%` }} />);

interface Props {
  packs: readonly Pack[];
  pack: number;
  review: AppState['review'];
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onSelect: (run: number) => void;
  /** What a screen reader is told about a filter or a bulk action. */
  onSay: (text: string) => void;
}

/** B15 and B7. `attr` is the chip's `data-f`; Helped keeps the prototype's "rescued", which the shared test drivers look for. */
const CHIPS: readonly { filter: ReviewFilter; label: string; attr: string }[] = [
  { filter: 'all', label: 'All', attr: 'all' },
  { filter: 'autonomous', label: 'Autonomous', attr: 'autonomous' },
  { filter: 'helped', label: 'Helped', attr: 'rescued' },
  { filter: 'failed', label: 'Failed', attr: 'failed' },
  { filter: 'suspect', label: 'Suspect', attr: 'suspect' },
  { filter: 'flagged', label: 'Flagged', attr: 'flagged' },
];
const CHIP_TITLE: Partial<Record<ReviewFilter, string>> = {
  suspect: 'Labelled runs where the rules and the labels disagree by more than 0.3 s',
  flagged: 'Episodes with low movement, jerky motion or an outlier length',
};

/** What a row says beyond what it shows: the outcome its dot stands for, and whether it is a proposal or left out of packs. */
const rowSays = (r: Run) => [OUTCOME_TEXT[outcomeOf(r)], isUnlabelled(r) ? 'proposed' : '', r.review?.excluded ? 'excluded from packs' : ''].filter(Boolean).join(', ');

/** The width under which Review is two steps and a pointer is a finger, as in the stylesheet. */
const PHONE = '(max-width: 760px)';
const onPhoneChange = (changed: () => void) => {
  const query = matchMedia(PHONE);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};

export function RunList({ packs, pack, review, menuOpen, onToggleMenu, onCloseMenu, onSelect, onSay }: Props) {
  const { filter, cur, sel, facts, lastBulk } = review;
  const dispatch = useDispatch();
  const [panel, setPanel] = useState<DataPanel | null>(null);
  useEffect(() => {
    const close = () => setPanel(null);
    addEventListener('click', close);
    return () => removeEventListener('click', close);
  }, []);
  const menu = useRef<HTMLDivElement>(null);
  useMenuFocus(menuOpen, menu);

  const list = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  // The chips are one line that scrolls sideways. A mouse wheel has no sideways motion, so over the chips it moves them.
  const chipRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = chipRow.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (ev.deltaX || el.scrollWidth <= el.clientWidth) return;
      ev.preventDefault();
      el.scrollBy({ left: ev.deltaY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const runs = packs[pack].runs;
  const show = runsShown(runs, filter, facts);
  // The counts are the server's (GET /api/review/counts); until it has answered, the same sums over the runs on the page.
  const local = (f: ReviewFilter) => runsShown(runs, f, facts).length;
  const counted: Record<ReviewFilter, number> = {
    all: facts?.counts?.all ?? local('all'),
    autonomous: facts?.counts?.autonomous ?? local('autonomous'),
    helped: facts?.counts?.helped ?? local('helped'),
    failed: facts?.counts?.failed ?? local('failed'),
    suspect: facts?.suspects.length ?? 0,
    flagged: facts?.flagged.length ?? 0,
  };
  const flagsOf = (r: Run) => facts?.flagged.find((f) => f.runId === r.id)?.flags ?? [];
  const selected = runs.filter((r) => sel.includes(r.e));
  const range = sel.length ? `#${Math.min(...sel)} to #${Math.max(...sel)}` : '';
  const open = runs.find((r) => r.e === cur);
  const [segment, setSegment] = useState(0);
  /** On a phone there is no Ctrl or Shift: with Select on, a tap on a row picks it for the bulk row instead of opening it. */
  const [picking, setPicking] = useState(false);
  const phone = useSyncExternalStore(onPhoneChange, () => matchMedia(PHONE).matches, () => false);
  const bulk = (edit: BulkEdit) => dispatch({ type: 'review/bulk', edit });
  /** Moves the focus to the row above or below; with Shift the selection grows to it. */
  const onRowKey = (ev: React.KeyboardEvent<HTMLButtonElement>, r: Run) => {
    if (ev.key === 'Escape' && sel.length) return dispatch({ type: 'review/clearSel' });
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    const next = show[show.findIndex((x) => x.e === r.e) + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    if (ev.shiftKey) {
      if (!sel.includes(r.e)) dispatch({ type: 'review/toggleSel', run: r.e });
      dispatch({ type: 'review/rangeSel', run: next.e });
    }
    ev.currentTarget.parentElement?.querySelector<HTMLElement>(`.run[data-e="${next.e}"]`)?.focus();
  };

  // Only the rows near the ones in view are in the page (lib/domain/window.ts). Every row is the same height, measured from a real one.
  const [view, setView] = useState({ row: 0, scrolled: 0, height: 0 });
  /** The sticky header's height, which the empty line under it fills the list below. */
  const [headHeight, setHeadHeight] = useState(0);
  const measure = () => {
    const el = list.current;
    setHeadHeight(head.current?.getBoundingClientRect().height ?? 0);
    const row = el?.querySelector<HTMLElement>('.run')?.getBoundingClientRect().height ?? 0;
    if (!el || !row) return;
    const headHeight = head.current?.offsetHeight ?? 0;
    const next = { row, scrolled: el.scrollTop, height: el.clientHeight - headHeight };
    const same = (a: typeof view) => {
      const before = windowOf(show.length, a.row, a.scrolled, a.height);
      const after = windowOf(show.length, next.row, next.scrolled, next.height);
      return a.row === next.row && before.start === after.start && before.end === after.end;
    };
    setView((was) => (same(was) ? was : next));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    addEventListener('resize', measure);
    return () => removeEventListener('resize', measure);
  });
  // The flagged list is short and its rows carry a second line, so all of it is in the page.
  const { start, end } = filter === 'flagged' ? { start: 0, end: show.length } : windowOf(show.length, view.row, view.scrolled, view.height);

  // Next and Previous run can pick a row outside the view, and a link can open one far down the list.
  const index = show.findIndex((r) => r.e === cur);
  useLayoutEffect(() => {
    const el = list.current;
    const row = el?.querySelector<HTMLElement>('.run')?.getBoundingClientRect().height ?? 0;
    if (!el || !row || index < 0 || !el.clientHeight) return;
    const to = scrollToShow(index, row, el.scrollTop, el.clientHeight - (head.current?.offsetHeight ?? 0));
    if (to !== null) el.scrollTop = to;
  }, [index, pack, filter]);

  return (
    <div className="list" id="rlist" ref={list} onScroll={measure}>
      <div className="lhead" ref={head}>
        <div className="me">
          <button
            type="button"
            className="pack"
            data-dd="pack"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.nativeEvent.stopPropagation();
              onToggleMenu();
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && !menuOpen) {
                e.preventDefault();
                onToggleMenu();
              }
            }}
          >
            <PackLabel pack={packs[pack]} />
            <Caret />
          </button>
          <div className="menu dmenu pmenu" role="menu" ref={menu} hidden={!menuOpen} onKeyDown={(e) => onMenuKey(e, onCloseMenu)} onClick={(e) => focusMenuButton(e.currentTarget)}>
            {packs.map((p, i) =>
              p.pending ? null : (
                <button key={i} type="button" role="menuitemradio" aria-checked={i === pack} data-pack={i} onClick={() => dispatch({ type: 'review/setPack', pack: i })}>
                  <PackLabel pack={p} menu />
                </button>
              ),
            )}
            <span className="mlabel">Datasets</span>
            {(['import', 'export'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="menuitem"
                data-panel={k}
                onClick={(e) => {
                  // The pack menu closes by hand: the page click that would close it would close the panel too.
                  e.nativeEvent.stopPropagation();
                  onToggleMenu();
                  setPanel(k);
                }}
              >
                {k === 'import' ? 'Import a dataset' : 'Export this pack'}
              </button>
            ))}
          </div>
          {panel && <DataMenu panel={panel} pack={packs[pack]} />}
        </div>
        <div className="chips" id="rchips" ref={chipRow} role="group" aria-label="Filter the runs">
          {CHIPS.map(({ filter: k, label, attr }) => (
            <button
              key={k}
              className={filter === k ? 'chip on' : 'chip'}
              data-f={attr}
              type="button"
              aria-pressed={filter === k}
              title={CHIP_TITLE[k]}
              onClick={() => {
                dispatch({ type: 'review/setFilter', filter: k });
                onSay(`${label}: ${counted[k]} ${counted[k] === 1 ? 'run' : 'runs'}`);
              }}
            >
              {`${label} ${counted[k]}`}
            </button>
          ))}
          {phone && (
          <button
            type="button"
            className={picking ? 'pick on' : 'pick'}
            id="rpick"
            aria-pressed={picking}
            title="Tap runs to pick them, then set their outcome or quality together"
            onClick={() => {
              if (picking) dispatch({ type: 'review/clearSel' });
              setPicking(!picking);
              onSay(picking ? 'Select off' : 'Select on: tap runs to pick them');
            }}
          >
            Select
          </button>
          )}
        </div>
        {sel.length > 0 && (
          <div className="bulk" id="rbulk" role="group" aria-label={`${sel.length} selected runs`}>
            <b className="mono" id="rbulkn">{`${sel.length} selected`}</b>
            <button type="button" className="chip" data-bulk="s" onClick={() => bulk({ type: 'set_outcome', outcome: 's' })}>
              Success
            </button>
            <button type="button" className="chip" data-bulk="f" onClick={() => bulk({ type: 'set_outcome', outcome: 'f' })}>
              Fail
            </button>
            <button type="button" className="chip" data-bulk="confirm" onClick={() => bulk({ type: 'confirm_labels' })}>
              Confirm
            </button>
            {selected.some((r) => !r.review?.excluded) && (
              <button type="button" className="chip" data-bulk="exclude" onClick={() => bulk({ type: 'set_excluded', excluded: true })}>
                Exclude
              </button>
            )}
            {selected.some((r) => r.review?.excluded) && (
              <button type="button" className="chip" data-bulk="include" onClick={() => bulk({ type: 'set_excluded', excluded: false })}>
                Include
              </button>
            )}
            <span className="bq" role="group" aria-label="Quality of the selected runs">
              {[1, 2, 3, 4, 5].map((q) => (
                <button key={q} type="button" className="chip" data-bulk={`q${q}`} aria-label={`Quality ${q}`} onClick={() => bulk({ type: 'set_quality', quality: q })}>
                  {q}
                </button>
              ))}
            </span>
            {open?.labels && (
              <span className="brange" role="group" aria-label={`Apply the labels of run ${open.e} to runs ${range}`}>
                <button type="button" className="chip" data-bulk="boundaries" title={`Every run numbered ${range} gets the subtask boundaries of #${open.e}, scaled to its length`} onClick={() => dispatch({ type: 'review/applyRange', apply: { type: 'boundaries' } })}>
                  {`Boundaries of #${open.e} to ${range}`}
                </button>
                <select id="rbseg" aria-label="Segment whose name is applied" value={Math.min(segment, open.labels.task.length - 1)} onChange={(ev) => setSegment(Number(ev.target.value))}>
                  {open.labels.task.map((t, i) => (
                    <option key={i} value={i}>{`${i + 1} · ${t[0] || 'no subtask yet'}`}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="chip"
                  data-bulk="relabel"
                  disabled={!open.labels.task[Math.min(segment, open.labels.task.length - 1)]?.[0]}
                  title={`Every run numbered ${range} gets this name on the same segment`}
                  onClick={() => dispatch({ type: 'review/applyRange', apply: { type: 'relabel', index: Math.min(segment, open.labels!.task.length - 1) } })}
                >
                  Name to range
                </button>
              </span>
            )}
            <button type="button" className="chip" data-bulk="clear" onClick={() => dispatch({ type: 'review/clearSel' })}>
              Clear
            </button>
          </div>
        )}
        {lastBulk && (
          <div className="bulk" id="rbulkdone">
            <span className="muted">{`${lastBulk.length} ${lastBulk.length === 1 ? 'run' : 'runs'} changed`}</span>
            <button type="button" className="chip" id="rbulkundo" onClick={() => dispatch({ type: 'review/bulkUndo' })}>
              Undo
            </button>
          </div>
        )}
      </div>
      {start > 0 && <div aria-hidden="true" style={{ height: start * view.row }} />}
      {show.slice(start, end).map((r) => {
        const picked = sel.includes(r.e);
        const flags = filter === 'flagged' ? flagsOf(r) : [];
        return (
          <Fragment key={r.e}>
            <button
              className={['run', r.e === cur ? 'on' : '', picked ? 'sel' : '', r.review?.excluded ? 'excl' : ''].filter(Boolean).join(' ')}
              data-e={r.e}
              type="button"
              aria-current={r.e === cur ? 'true' : undefined}
              aria-pressed={sel.length ? picked : undefined}
              title={`${r.name ? r.name + ' · ' : ''}${r.t}`}
              onClick={(ev) => {
                if (ev.shiftKey) dispatch({ type: 'review/rangeSel', run: r.e });
                else if (ev.metaKey || ev.ctrlKey || picking) dispatch({ type: 'review/toggleSel', run: r.e });
                else onSelect(r.e);
              }}
              onKeyDown={(ev) => onRowKey(ev, r)}
            >
              <span className={`dot ${OUTCOME_DOT[outcomeOf(r)]}`} />
              <span className={r.name ? 'nm muted' : 'nm muted mono'}>{r.name || '#' + r.e}</span>
              <span className="sr">{`, ${rowSays(r)},`}</span>
              <span className="bar">
                <SegBar run={r} />
              </span>
              <span className="t mono muted" title={`Started at ${r.t}`}>{r.t}</span>
            </button>
            {flags.length > 0 && (
              <div className="rflag" data-flag={r.e}>
                <span className="muted">{flags.map((f) => FLAG_TEXT[f]).join(', ')}</span>
                <button
                  type="button"
                  className={r.review?.excluded ? 'chip on' : 'chip'}
                  data-excl={r.e}
                  aria-pressed={!!r.review?.excluded}
                  aria-label={`${r.review?.excluded ? 'Excluded' : 'Exclude'} run ${r.e} from packs`}
                  onClick={() => dispatch({ type: 'review/setExcluded', run: r.e, excluded: !r.review?.excluded })}
                >
                  {r.review?.excluded ? 'Excluded' : 'Exclude'}
                </button>
              </div>
            )}
          </Fragment>
        );
      })}
      {show.length === 0 && (
        <p className="lempty muted" id="rempty" style={{ height: `calc(100% - ${headHeight}px)` }}>
          No runs here.
        </p>
      )}
      {end < show.length && <div aria-hidden="true" style={{ height: (show.length - end) * view.row }} />}
    </div>
  );
}
