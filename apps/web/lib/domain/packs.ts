import { RUNS } from './runs';
import { seedDemos } from './seed';
import { rescueFrames } from './labels';
import type { DataKind, DataSel, DemoPack, Pack, Run, Seg } from './types';

/** Example runs from the prototype's fixed-seed generator; k of total succeed. */
export function fakeRuns(k: number, total: number, start: string, seed: number): Run[] {
  let x = seed;
  const rnd = () => (x = (x * 9301 + 49297) % 233280) / 233280;
  const fails = new Set<number>();
  while (fails.size < total - k) fails.add(Math.floor(rnd() * total));
  let [h, m] = start.split(':').map(Number);
  return Array.from({ length: total }, (_, e): Run => {
    const n = 300 + Math.round(rnd() * 500);
    const f = fails.has(e);
    const at = Math.round(n * (0.4 + rnd() * 0.3));
    m += 1 + Math.round(rnd() * 1.4);
    if (m >= 60) {
      m -= 60;
      h++;
    }
    const s: Seg[] = f ? [['b', 0, at], ['e', at, n - at]] : [['b', 0, n]];
    return { e, o: f ? 'f' : 's', n, t: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, s, tr: false };
  });
}

export const pname = (p: Pick<Pack, 'model' | 'planner'>) => p.model + (p.planner ? ' + ' + p.planner : '');

/** Name and day of the pack a data source points at. */
export const sourcePack = (sel: Pick<DataSel, 'k' | 'pack'>, packs: readonly Pack[], demos: readonly DemoPack[]) =>
  sel.k === 'teleop' ? demos[sel.pack] : packs[sel.pack];

const sourceRuns = (sel: Pick<DataSel, 'k' | 'pack'>, packs: readonly Pack[], demos: readonly DemoPack[]) =>
  sel.k === 'teleop' ? demos[sel.pack].runs : packs[sel.pack].runs;

/** Frames one source contributes: whole episodes for teleop, only the rescue stretch for recoveries. */
export function selFrames(sel: DataSel, packs: readonly Pack[], demos: readonly DemoPack[]): number {
  const runs = sourceRuns(sel, packs, demos);
  return sel.runs.reduce((a, e) => {
    const r = runs.find((x) => x.e === e);
    if (!r) return a;
    return a + (sel.k === 'teleop' ? r.n : rescueFrames(r as Run));
  }, 0);
}

export function selText(sel: readonly DataSel[]): string {
  return (['teleop', 'rec'] as DataKind[])
    .map((k) => {
      const n = sel.filter((x) => x.k === k).reduce((a, x) => a + x.runs.length, 0);
      return n ? `${n} ${k === 'teleop' ? 'teleop demos' : 'rescues'}` : '';
    })
    .filter(Boolean)
    .join(' + ');
}

/** Training always uses the task prompt; episodes with subtask labels also train once per subtask prompt. */
export function promptText(sel: readonly DataSel[], demos: readonly DemoPack[], subtaskCount: number): string {
  let lab = 0;
  let tot = 0;
  sel.forEach((x) => {
    tot += x.runs.length;
    if (x.k === 'rec' || demos[x.pack].lab) lab += x.runs.length;
  });
  return promptLine(lab, tot, subtaskCount);
}

/** The prompts line of a receipt: `lab` of `tot` episodes carry subtask labels. */
export const promptLine = (lab: number, tot: number, subtaskCount: number): string =>
  !lab ? 'Task only' : `Task + ${subtaskCount} subtasks${lab < tot ? ` on ${lab} of ${tot} episodes` : ''}`;

/** A planner can only switch subtasks on a model that trained with subtask prompts. */
export function subOK(model: string, packs: readonly Pack[]): boolean {
  const p = packs.find((q) => q.model === model && q.sel);
  return !!p && p.prompts !== 'Task only';
}

/** Run ids as ranges, e.g. "#0–3, #7". */
export function ids(es: readonly number[]): string {
  const out: [number, number][] = [];
  es.forEach((e) => {
    const l = out[out.length - 1];
    if (l && e === l[1] + 1) l[1] = e;
    else out.push([e, e]);
  });
  return out.map(([a, b]) => (b > a ? `#${a}–${b}` : `#${a}`)).join(', ');
}

const allOf = (k: DataKind, pack: number, runs: readonly { e: number }[]): DataSel => ({ k, pack, runs: runs.map((r) => r.e) });

/**
 * Seed packs in list order: the real Oct 26 session, then three examples.
 * Only the real session starts picked as training data.
 */
export function seedPacks(subtaskCount: number): Pack[] {
  const demos = seedDemos();
  const lora = { base: 'pi0.5', method: 'LoRA', data: '', prompts: '' };
  const real: Pack = { ...lora, model: 'pi0.5 LoRA v2', day: 'Oct 26', batch: 'round 2b', runs: RUNS.map((r) => ({ ...r, s: r.s.map((s): Seg => [...s]), tr: true })), recipe: 'Teleop' };
  const rules: Pack = { ...lora, model: 'pi0.5 LoRA v2', planner: 'Rules', day: 'Oct 26', runs: fakeRuns(17, 20, '10:12', 5), ex: true, recipe: 'Teleop' };
  const v1b: Pack = { ...lora, model: 'pi0.5 LoRA v1b', day: 'Oct 25', runs: fakeRuns(10, 20, '21:10', 7), ex: true, recipe: 'Teleop + DAgger' };
  const v1: Pack = { ...lora, model: 'pi0.5 LoRA v1', day: 'Oct 24', runs: fakeRuns(14, 20, '18:02', 11), ex: true, recipe: 'Teleop' };
  const packs = [real, rules, v1b, v1];
  real.sel = [allOf('teleop', 0, demos[0].runs)];
  rules.sel = real.sel;
  v1.sel = [allOf('teleop', 1, demos[1].runs)];
  v1b.sel = [allOf('teleop', 1, demos[1].runs), allOf('rec', 3, v1.runs.filter((r) => rescueFrames(r)))];
  packs.forEach((p) => {
    p.data = selText(p.sel!);
    p.prompts = promptText(p.sel!, demos, subtaskCount);
  });
  return packs;
}

export const successCount = (runs: readonly Run[]) => runs.filter((r) => r.o === 's').length;
export const ratePercent = (runs: readonly Run[]) => Math.round((successCount(runs) / runs.length) * 100);
export const runsLabel = (n: number) => `${n} run${n === 1 ? '' : 's'}`;
