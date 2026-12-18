'use client';

import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { FPS } from '@/lib/domain';
import { extent, linePath, loadFrames, type FrameSeries } from './frames';
import type { RunMedia } from './media';

const W = 820;
const H = 110;
/** Six series colors are defined; a robot with more joints shows the first six in the state chart and any one of them in the action chart. */
const MAX_STATE_LINES = 6;

type Loaded = { key: string; series: FrameSeries } | { key: string; error: true };

interface Props {
  /** The stored files of the open run; null for a run that has none. */
  media: RunMedia | null;
  frames: number;
  /** The frame the play-head is on. */
  frame: number;
  onSeek: (frame: number) => void;
}

const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(3));

/**
 * Joint state and action over the run, under the lanes and on the same time axis, with the play-head drawn through both.
 * A run with stored files keeps the full height from the first paint, so nothing moves when the table arrives.
 */
export function Charts({ media, frames, frame, onSeek }: Props) {
  const file = media?.frames;
  const key = file?.url ?? '';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [joint, setJoint] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (!file) return;
    let current = true;
    loadFrames(file).then(
      (series) => current && setLoaded({ key, series }),
      () => current && setLoaded({ key, error: true }),
    );
    return () => {
      current = false;
    };
    // `key` is the file's URL, which names it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!media) {
    return (
      <p className="charts none muted" id="charts">
        No joint data is stored for this run.
      </p>
    );
  }
  const mine = loaded?.key === key ? loaded : null;
  if (file === null || (mine && 'error' in mine)) {
    return (
      <section className="charts" id="charts" aria-label="Joint state and action">
        <p className="muted">{file === null ? 'No joint data is stored for this run.' : 'The stored joint data could not be read.'}</p>
      </section>
    );
  }
  if (!mine) {
    return (
      <section className="charts" id="charts" aria-label="Joint state and action" aria-busy="true">
        <p className="muted">Loading joint data…</p>
      </section>
    );
  }

  const { series } = mine;
  const n = series.frames;
  const j = Math.min(joint, Math.max(0, series.action.length - 1));
  /** The dataset's own name of a joint when its manifest lists one for each, else j1 to jN. */
  const jointName = (i: number) => (media.joints?.length === series.state.length ? media.joints[i] : undefined) ?? `j${i + 1}`;
  const stateLines = series.state.slice(0, MAX_STATE_LINES);
  const stateRange = extent(stateLines);
  const actionLines = [series.action[j] ?? [], series.policy[j] ?? []];
  const actionRange = extent(actionLines);
  /** The run's frame under the pointer or the play-head, as a row of the table. */
  const at = Math.min(n - 1, Math.max(0, hover ?? Math.round((frame / Math.max(1, frames - 1)) * (n - 1))));
  const left = (row: number) => `${(row / Math.max(1, n - 1)) * 100}%`;
  const rowAt = (ev: MouseEvent<HTMLDivElement>) => {
    // Inside the border, which is where the lines and the play-head are drawn.
    const el = ev.currentTarget;
    return Math.round(Math.min(1, Math.max(0, (ev.clientX - el.getBoundingClientRect().left - el.clientLeft) / el.clientWidth)) * (n - 1));
  };
  const plot = (label: string, range: [number, number], lines: ReactNode) => (
    <div
      className="plot"
      onPointerMove={(ev) => setHover(rowAt(ev))}
      onPointerLeave={() => setHover(null)}
      // The click goes where the crosshair is: a click reports whole pixels, the pointer before it reported fractions.
      onClick={(ev) => onSeek(Math.round(((hover ?? rowAt(ev)) / Math.max(1, n - 1)) * Math.max(0, frames - 1)))}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} className="grid" x1="0" x2={W} y1={H * g} y2={H * g} />
        ))}
        {lines}
      </svg>
      <span className="ymax mono">{range[1].toFixed(2)}</span>
      <span className="ymin mono">{range[0].toFixed(2)}</span>
      <span className="chead" style={{ left: left(Math.round((frame / Math.max(1, frames - 1)) * (n - 1))) }} />
      {hover !== null && <span className="chover" style={{ left: left(hover) }} />}
    </div>
  );

  return (
    <section className="charts" id="charts" aria-label="Joint state and action">
      <figure id="chart-state">
        <figcaption>
          <b>Joint state</b>
          <span className="clegend" role="radiogroup" aria-label="Joint shown in the action chart">
            {series.action.map((_, i) => (
              <button key={i} type="button" role="radio" aria-checked={i === j} className={i === j ? 'cjoint on' : 'cjoint'} data-joint={i} onClick={() => setJoint(i)}>
                {i < MAX_STATE_LINES && <i className={`csw s${i}`} />}
                {jointName(i)}
              </button>
            ))}
          </span>
        </figcaption>
        {plot(
          `Joint state, ${stateLines.length} joints over ${(n / FPS).toFixed(1)} seconds`,
          stateRange,
          stateLines.map((line, i) => <path key={i} className={i === j ? `cline s${i} on` : `cline s${i}`} d={linePath(line, stateRange, W, H)} />),
        )}
      </figure>
      <figure id="chart-action">
        <figcaption>
          <b>{`Action · ${jointName(j)}`}</b>
          <span className="clegend">
            <span className="ckey">
              <i className="csw sent" />
              Sent to the robot
            </span>
            <span className="ckey">
              <i className="csw policy" />
              Policy
            </span>
          </span>
        </figcaption>
        {plot(
          `Action of joint ${jointName(j)}: what the policy proposed and what was sent`,
          actionRange,
          <>
            <path className="cline policy" d={linePath(actionLines[1], actionRange, W, H)} />
            <path className="cline sent" d={linePath(actionLines[0], actionRange, W, H)} />
          </>,
        )}
      </figure>
      <div className="caxis mono muted" aria-hidden="true">
        <span>0 s</span>
        <span>{`${(n / FPS / 2).toFixed(1)} s`}</span>
        <span>{`${(n / FPS).toFixed(1)} s`}</span>
      </div>
      <p className="cread mono" id="cread">
        {`${(at / FPS).toFixed(1)} s · f ${at} · state ${num(series.state[j]?.[at])} · sent ${num(series.action[j]?.[at])} · policy ${num(series.policy[j]?.[at])}`}
      </p>
    </section>
  );
}
