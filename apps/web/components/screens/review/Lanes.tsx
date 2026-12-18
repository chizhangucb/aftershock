'use client';

import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import type { RunReview } from '@/lib/contract';
import { FAILURE_EVENT_LABEL, FPS, UNLABELED, capitalize, fs, type Run, type RunLabels, type Span } from '@/lib/domain';
import { useDispatch, useStore, type Drag } from '@/lib/store';

export interface Tip {
  on: boolean;
  text: string;
  x: number;
  y: number;
}

interface Props {
  run: Run;
  labels: RunLabels;
  /** Which labels are still proposals, and where each rescue turns from recovery into correction. */
  review?: RunReview;
  editing: boolean;
  drag: Drag | null;
  /** Play-head position, 0 to 1. */
  frac: number;
  /** The frame the play-head is on. */
  frame: number;
  onTip: (tip: Pick<Tip, 'text' | 'x' | 'y'> | null) => void;
  /** A click on the scrub strip, as a fraction of the run. */
  onScrub: (frac: number) => void;
  /** A drag changed the labels, so the edit panel is drawn afresh. */
  onEdited: () => void;
}

const seconds = (frames: number) => (frames / FPS).toFixed(1);

export function Lanes({ run, labels, review, editing, drag, frac, frame, onTip, onScrub, onEdited }: Props) {
  const dispatch = useDispatch();
  const store = useStore();
  const root = useRef<HTMLDivElement>(null);
  const P = (x: number) => (x / run.n) * 100;

  const frameAt = (ev: { clientX: number }) => {
    const r = root.current!.getBoundingClientRect();
    return Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * run.n);
  };
  const at = (ev: PointerEvent) => ({ x: ev.clientX + 12, y: ev.clientY - 30 });

  const rescues = review?.rescues ?? [];
  /** B16. The two parts of a rescue that has both, by where it starts; a rescue that is all correction stays one stretch. */
  const partsOf = (start: number) => {
    const r = rescues.find((x) => x.start === start);
    return r && r.split > r.start && r.split < r.end ? r : undefined;
  };
  /** An unlabeled segment proposes nothing, so only a named one is marked. */
  const proposed = (i: number) => review?.task[i]?.state === 'proposed' && labels.task[i]?.[0] !== UNLABELED;

  const lane = <N extends string>(arr: Span<N>[], cls: (d: Span<N>, i: number) => string, tip: (d: Span<N>) => string, name: 'drive' | 'task') => (
    <>
      <div className="fill">
        {arr.map((d, i) => {
          const parts = name === 'drive' && d[0] === 'e' ? partsOf(d[1]) : undefined;
          const mark = name === 'task' && proposed(i) ? ' · proposed' : '';
          const said = parts
            ? `Rescue, ${seconds(d[1])} to ${seconds(d[2])} seconds: recovery to ${seconds(parts.split)}, then correction`
            : `${tip(d)}${mark ? ', proposed' : ''}, ${seconds(d[1])} to ${seconds(d[2])} seconds`;
          return (
            <i
              key={i}
              className={['sg', cls(d, i), mark ? 'prop' : ''].filter(Boolean).join(' ')}
              data-tip={`${tip(d)}${mark} · ${fs(d[1])} to ${fs(d[2])}`}
              style={{ left: `${P(d[1])}%`, width: `${P(d[2] - d[1])}%` }}
              role="img"
              tabIndex={0}
              aria-label={said}
              onFocus={(ev) => {
                const box = ev.currentTarget.getBoundingClientRect();
                const text = parts ? `Recovery · ${fs(parts.start)} to ${fs(parts.split)}, Correction · ${fs(parts.split)} to ${fs(parts.end)}` : (ev.currentTarget.dataset.tip ?? '');
                onTip({ text, x: box.left, y: box.top - 30 });
              }}
              onBlur={() => onTip(null)}
            >
              {parts && (
                <>
                  <i className="part" data-tip={`Recovery · ${fs(parts.start)} to ${fs(parts.split)}`} style={{ left: 0, width: `${((parts.split - parts.start) / (parts.end - parts.start)) * 100}%` }} />
                  <i className="part" data-tip={`Correction · ${fs(parts.split)} to ${fs(parts.end)}`} style={{ right: 0, width: `${((parts.end - parts.split) / (parts.end - parts.start)) * 100}%` }} />
                </>
              )}
            </i>
          );
        })}
      </div>
      {editing && arr.slice(1).map((d, i) => <span key={i} className="handle" data-lane={name} data-i={i + 1} style={{ left: `${P(d[1])}%` }} />)}
    </>
  );

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    if (!editing) return;
    const target = ev.target as Element;
    const h = target.closest<HTMLElement>('.handle');
    const fm = target.closest('#fmark');
    const em = target.closest<HTMLElement>('.emark');
    if (!h && !fm && !em) return;
    const grabbed: Drag = em
      ? { kind: 'event', id: em.dataset.event! }
      : fm
        ? { kind: 'fail' }
        : h!.dataset.split !== undefined
        ? { kind: 'split', rescue: Number(h!.dataset.split) }
        : { kind: 'boundary', lane: h!.dataset.lane === 'drive' ? 'drive' : 'task', i: Number(h!.dataset.i) };
    dispatch({ type: 'review/dragStart', drag: grabbed });
    ev.currentTarget.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  };

  const onPointerMove = (ev: PointerEvent<HTMLDivElement>) => {
    if (drag) {
      let f = frameAt(ev);
      dispatch({ type: 'review/dragMove', frame: f });
      if (drag.kind === 'boundary') {
        // The reducer keeps a boundary between its neighbours; the tooltip shows where it landed.
        const s = store.getState();
        const moved = s.packs[s.review.pack].runs.find((r) => r.e === s.review.cur)?.labels?.[drag.lane][drag.i];
        if (moved) f = moved[1];
      }
      if (drag.kind === 'split') {
        const s = store.getState();
        f = s.packs[s.review.pack].runs.find((r) => r.e === s.review.cur)?.review?.rescues[drag.rescue]?.split ?? f;
      }
      if (drag.kind === 'event') {
        const s = store.getState();
        f = s.packs[s.review.pack].runs.find((r) => r.e === s.review.cur)?.review?.events?.find((x) => x.id === drag.id)?.frame ?? f;
      }
      onEdited();
      onTip({ text: fs(f), ...at(ev) });
      return;
    }
    const t = (ev.target as Element).closest<HTMLElement>('[data-tip]');
    onTip(t ? { text: t.dataset.tip ?? '', ...at(ev) } : null);
  };

  const showFail = run.o === 'f' && labels.fail != null;
  const onSplitKey = (ev: KeyboardEvent, rescue: number, split: number) => {
    const by = ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowRight' ? 1 : 0;
    if (!by) return;
    ev.preventDefault();
    // The page's own arrow keys step the video; on this handle they move the split, a second at a time with Shift.
    ev.stopPropagation();
    dispatch({ type: 'review/moveSplit', rescue, frame: split + by * (ev.shiftKey ? FPS : 1) });
    onEdited();
  };

  const events = review?.events ?? [];
  const onEventKey = (ev: KeyboardEvent, id: string, at: number) => {
    const by = ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowRight' ? 1 : 0;
    if (!by) return;
    ev.preventDefault();
    // As on the split handle: here the arrow keys move the event, a second at a time with Shift, and the video stays.
    ev.stopPropagation();
    dispatch({ type: 'review/moveEvent', id, frame: at + by * (ev.shiftKey ? FPS : 1) });
    onEdited();
  };

  return (
    <div
      className={editing ? 'lanes editing' : 'lanes'}
      id="lanes"
      ref={root}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => {
        if (drag) dispatch({ type: 'review/dragEnd' });
        onTip(null);
      }}
      onPointerLeave={() => {
        if (!drag) onTip(null);
      }}
    >
      <div className="lane" id="ldrive">
        {lane(labels.drive, (d) => d[0], (d) => (d[0] === 'b' ? 'Policy' : 'Rescue'), 'drive')}
        {rescues.map((r, k) => (r.split > r.start && r.split < r.end ? <span key={k} className="lsplit" id={k === 0 ? 'lsplit' : undefined} style={{ left: `${P(r.split)}%` }} /> : null))}
        {editing &&
          rescues.map((r, k) => (
            <span
              key={k}
              className="handle split"
              data-split={k}
              style={{ left: `${P(r.split)}%` }}
              role="slider"
              tabIndex={0}
              aria-label="Where recovery ends and correction starts"
              aria-valuemin={r.start}
              aria-valuemax={r.end}
              aria-valuenow={r.split}
              aria-valuetext={`${seconds(r.split)} seconds`}
              onKeyDown={(ev) => onSplitKey(ev, k, r.split)}
            />
          ))}
      </div>
      <div className="lane task" id="ltask">
        {/* An unlabeled segment has no color of its own: the bare track shows through. */}
        {lane(labels.task, (d, i) => (d[0] === UNLABELED ? '' : 't' + i), (d) => (d[0] === UNLABELED ? 'No subtask yet' : capitalize(d[0])), 'task')}
      </div>
      <div
        className="tl"
        id="tl"
        title="Click to move the playhead"
        role="slider"
        tabIndex={0}
        aria-label="Play-head"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, run.n - 1)}
        aria-valuenow={frame}
        aria-valuetext={`${seconds(frame)} seconds, frame ${frame}`}
        onClick={(ev: MouseEvent) => onScrub(frameAt(ev) / run.n)}
      />
      <span className="head" id="tlhead" style={{ left: `${frac * 100}%` }} />
      {/* B6. Failure events: any number per run, each a small mark above the lanes. In the editor a mark is dragged, or moved with the arrow keys. */}
      {events.map((x) => {
        const name = FAILURE_EVENT_LABEL[x.kind];
        return (
          <span
            key={x.id}
            className={`emark k-${x.kind}`}
            data-event={x.id}
            data-kind={x.kind}
            data-tip={`${name} · ${fs(x.frame)}`}
            style={{ left: `${P(x.frame)}%` }}
            tabIndex={0}
            {...(editing
              ? {
                  role: 'slider',
                  'aria-label': `${name} event`,
                  'aria-valuemin': 0,
                  'aria-valuemax': Math.max(0, run.n - 1),
                  'aria-valuenow': x.frame,
                  'aria-valuetext': `${seconds(x.frame)} seconds`,
                  onKeyDown: (ev: KeyboardEvent) => onEventKey(ev, x.id, x.frame),
                }
              : { role: 'img', 'aria-label': `${name}, ${seconds(x.frame)} seconds` })}
            onFocus={(ev) => {
              const box = ev.currentTarget.getBoundingClientRect();
              onTip({ text: `${name} · ${fs(x.frame)}`, x: box.left, y: box.top - 30 });
            }}
            onBlur={() => onTip(null)}
          />
        );
      })}
      <span
        className="fmark"
        id="fmark"
        hidden={!showFail}
        style={showFail ? { left: `${P(labels.fail!)}%` } : undefined}
        data-tip={showFail ? `${labels.ftype || 'Failed'}${review?.fail?.state === 'proposed' ? ' · proposed' : ''} · ${fs(labels.fail!)}` : undefined}
      />
    </div>
  );
}
