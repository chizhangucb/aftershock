'use client';

import type { ApiTrainJob, ApiTrainJobDetail } from '@/lib/contract';
import { jobCard, lossPath, receiptLine, type CardPhase, type JobCard } from '@/lib/domain';
import { useOrigin } from '../../origin';
import type { TrainQueue } from './queue';

/** The phases a job waits in before a runner reports. Their card is one fixed height, so nothing under it moves while it waits. */
const WAITING: readonly CardPhase[] = ['sending', 'blocked', 'waiting', 'queued', 'claimed'];

const HEAD: Record<'active' | 'done' | 'failed', { mark: string; verb: string }> = {
  active: { mark: '✓', verb: 'Training' },
  done: { mark: '✓', verb: 'Trained' },
  failed: { mark: '✗', verb: 'Not trained' },
};
const headOf = (phase: CardPhase) => HEAD[phase === 'done' ? 'done' : phase === 'failed' || phase === 'cancelled' ? 'failed' : 'active'];

function Loss({ detail, job }: { detail: ApiTrainJobDetail | undefined; job: ApiTrainJob }) {
  const curve = detail ? lossPath(detail.loss, job.progress.totalSteps) : null;
  if (!curve) return null;
  return (
    <figure className="jloss">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`Loss from ${curve.max.toPrecision(3)} to ${curve.min.toPrecision(3)} over ${detail!.loss.length} reports`}>
        <path d={curve.d} />
      </svg>
      <figcaption className="muted mono">{`loss ${curve.max.toPrecision(3)} → ${detail!.loss.at(-1)!.loss.toPrecision(3)} · ${detail!.loss.length} reports`}</figcaption>
    </figure>
  );
}

function Body({ card, job, detail, queue, first }: { card: JobCard; job: ApiTrainJob | null; detail: ApiTrainJobDetail | undefined; queue: TrainQueue; first: boolean }) {
  const receipt = job && receiptLine(job);
  return (
    <div className={WAITING.includes(card.phase) ? 'jbody wait' : 'jbody'} id={first ? 'tjob' : undefined} data-phase={card.phase} data-job={job?.id}>
      <div className="jrow">
        <span className="jpill" data-phase={card.phase} role="status">
          {card.pill}
        </span>
        <span className="grow" />
        {card.canCancel && job && (
          <button type="button" className="chip" data-act="cancel" onClick={() => queue.cancel(job.id)}>
            Cancel
          </button>
        )}
        {card.canRequeue && job && (
          <button type="button" className="chip" data-act="requeue" onClick={() => queue.requeue(job.id)}>
            Queue again
          </button>
        )}
      </div>
      {card.progress !== null && job && (
        <div className="jbar" role="progressbar" aria-label="Training steps" aria-valuemin={0} aria-valuemax={job.progress.totalSteps} aria-valuenow={job.progress.step ?? 0}>
          <i style={{ width: `${card.progress * 100}%` }} />
        </div>
      )}
      {card.lines.map((line, i) => (
        <p key={i} className={i ? 'muted' : undefined}>
          {line}
        </p>
      ))}
      {card.command && <code className="jcmd mono">{card.command}</code>}
      {job && (card.phase === 'training' || card.phase === 'done') && <Loss detail={detail} job={job} />}
      {card.showLog && (
        <details className="jlogs" open>
          <summary>{detail?.log.length ? `Last ${detail.log.length} log lines` : 'The runner sent no log lines'}</summary>
          {detail?.log.length ? (
            <pre className="jlog mono" tabIndex={0} aria-label="Runner log">
              {detail.log.join('\n')}
            </pre>
          ) : null}
        </details>
      )}
      {receipt && !WAITING.includes(card.phase) && <p className="muted jreceipt">{`Receipt: ${receipt}`}</p>}
    </div>
  );
}

/**
 * B4. The prototype's green notice, kept as the head of a live card: under it, the job's state as the server holds it.
 * `made` is the model the Train button was just pressed for; its card shows before the server has answered.
 */
export function JobCards({ made, queue }: { made: string | null; queue: TrainQueue }) {
  const origin = useOrigin();
  const now = queue.readAt ?? 0;
  const sending = made !== null && !queue.jobs.some((job) => job.model === made);
  const cards: { key: string; name: string; job: ApiTrainJob | null }[] = [
    ...(sending ? [{ key: 'sending', name: made, job: null }] : []),
    ...queue.jobs.map((job) => ({ key: job.id, name: job.model, job })),
  ];
  return (
    <>
      {cards.map(({ key, name, job }, i) => {
        const card = jobCard(job, queue.runners, now, origin);
        const head = headOf(card.phase);
        return (
          <div className="jcard" key={key} data-model={name}>
            <div className={head.verb === 'Not trained' ? 'done bad' : 'done'}>
              {`${head.mark} ${head.verb} `}
              <span className="mono">{name}</span>
              <span className="grow"></span>
              <a href="#results">Results ›</a>
            </div>
            <Body card={card} job={job} detail={job ? queue.details[job.id] : undefined} queue={queue} first={i === 0} />
          </div>
        );
      })}
    </>
  );
}
