import { isRescued, rescueFrames } from './labels';
import { DEFAULT_SETUP, stepsText } from './trainjob';
import type { DataKind, DataSel, DemoPack, Model, Pack, Run, TrainMethod } from './types';

export const SOURCES: Record<DataKind, { name: string; unit: string }> = {
  teleop: { name: 'Teleop demos', unit: 'episodes' },
  rec: { name: 'Recoveries', unit: 'rescues' },
};
export const DATA_KINDS: DataKind[] = ['teleop', 'rec'];

export interface SourceRow {
  /** Index into demos (teleop) or packs (rec). */
  pack: number;
  label: Pick<Pack, 'model' | 'planner' | 'day' | 'ex'>;
  /** `id` and `video` are set for a run that has stored camera files: its row can show a picture of the run. */
  runs: { e: number; tr: boolean; frames: number; id?: string; video?: boolean; demo?: boolean }[];
}

/** A run a person drove from the first frame to the last, as every episode of an imported teleop dataset is: a demonstration, not a rescue. */
export const isWholeDemo = (r: Pick<Run, 's'>) => r.s.length > 0 && r.s.every((seg) => seg[0] === 'e' || seg[2] === 0);

/**
 * Rows of one data card. Teleop lists every demo pack with all its episodes.
 * Recoveries lists every model pack that has run, but only its rescued runs, because the rescue is the DAgger label.
 */
export function sourceRows(k: DataKind, packs: readonly Pack[], demos: readonly DemoPack[]): SourceRow[] {
  if (k === 'teleop') return demos.map((p, pack) => ({ pack, label: p, runs: p.runs.map((r) => ({ e: r.e, tr: r.tr, frames: r.n })) }));
  return packs.flatMap((p, pack) =>
    p.pending ? [] : [{ pack, label: p, runs: p.runs.filter(isRescued).map((r) => ({ e: r.e, tr: r.tr, frames: rescueFrames(r), ...(r.id && r.cams?.length ? { id: r.id, video: true } : {}), ...(isWholeDemo(r) ? { demo: true } : {}) })) }],
  );
}

export interface Picked {
  rows: SourceRow[];
  eps: number;
  frames: number;
  packs: number;
  /** How many of `eps` are whole demonstrations that sit in the Recoveries card. */
  demos: number;
}

export function picked(k: DataKind, packs: readonly Pack[], demos: readonly DemoPack[]): Picked {
  const rows = sourceRows(k, packs, demos);
  let eps = 0;
  let frames = 0;
  let np = 0;
  let whole = 0;
  rows.forEach((x) => {
    const on = x.runs.filter((r) => r.tr);
    if (on.length) np++;
    eps += on.length;
    whole += on.filter((r) => r.demo).length;
    on.forEach((r) => (frames += r.frames));
  });
  return { rows, eps, frames, packs: np, demos: whole };
}

/**
 * How many picked episodes are teleop demonstrations and how many are rescues, for the recipe and the receipt.
 * A model run whose picked run a person drove from the first frame to the last (an imported dataset, say) sits in the
 * Recoveries card, because it is a run with files, but it is a demonstration and is counted as one.
 */
export function recipeCounts(packs: readonly Pack[], demos: readonly DemoPack[]): { teleop: number; rec: number } {
  const whole = packs.reduce((n, p) => n + (p.pending ? 0 : p.runs.filter((r) => r.tr && isWholeDemo(r)).length), 0);
  return { teleop: picked('teleop', packs, demos).eps + whole, rec: picked('rec', packs, demos).eps - whole };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** The picked part of a card in words. The Recoveries card names its whole demonstrations apart from its rescues. */
export function sourceSummary(k: DataKind, q: Picked): string {
  if (!q.eps) return 'None picked';
  const rescues = q.eps - q.demos;
  const what = k === 'teleop' || !q.demos ? `${q.eps} ${SOURCES[k].unit}` : [rescues ? `${rescues} rescues` : '', count(q.demos, 'demo')].filter(Boolean).join(' + ');
  return `${q.packs} pack${q.packs > 1 ? 's' : ''} · ${what}`;
}

export function recipeName(teleopEps: number, recEps: number): string {
  return teleopEps && recEps ? 'Teleop + DAgger' : recEps ? 'DAgger' : 'Teleop';
}

export function recipeLine(teleopEps: number, recEps: number): string {
  return !(teleopEps + recEps) ? 'Pick at least one run.' : `Recipe: ${recipeName(teleopEps, recEps)}`;
}

export function trainSummary(packs: readonly Pack[], demos: readonly DemoPack[], steps = DEFAULT_SETUP.steps): string {
  const t = picked('teleop', packs, demos);
  const r = picked('rec', packs, demos);
  return `${t.eps + r.eps} episodes · ${(t.frames + r.frames).toLocaleString('en-US')} frames · ${stepsText(steps)}`;
}

/** Next free version name in the base model's family, e.g. "pi0.5 LoRA v3". */
export function trainName(models: readonly Model[], base: number, method: TrainMethod): string {
  const m = models[base];
  const lora = method === 'lora';
  const n = models.filter((x) => x.fam === m.fam && !x.base && / LoRA /.test(x.name) === lora).length;
  return `${m.fam}${lora ? ' LoRA' : ''} v${n + 1}`;
}

export const modelOptionLabel = (m: Model) => m.name + (m.cur ? ' (current)' : m.base ? ' · base' : '');

/** The picked runs of every source, in card order, as a new model's training selection. */
export function pickedSel(packs: readonly Pack[], demos: readonly DemoPack[]): DataSel[] {
  return DATA_KINDS.flatMap((k) =>
    sourceRows(k, packs, demos)
      .map((x): DataSel => ({ k, pack: x.pack, runs: x.runs.filter((r) => r.tr).map((r) => r.e) }))
      .filter((x) => x.runs.length),
  );
}

export function mixText(teleopEps: number, recEps: number): string {
  return [teleopEps ? teleopEps + ' teleop' : '', recEps ? recEps + ' rescues' : ''].filter(Boolean).join(' + ');
}
