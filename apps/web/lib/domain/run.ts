import { RULE, RULE_FALLBACK } from './seed';
import type { Pack, PlannerSetup } from './types';

export interface PlannerOption {
  value: string;
  label: string;
  disabled: boolean;
}

export function plannerOptions(pl: PlannerSetup): PlannerOption[] {
  return [
    { value: '', label: 'No planner', disabled: false },
    ...(pl.rules ? [{ value: 'Rules', label: 'Planner: Rules', disabled: false }] : []),
    ...pl.llm.map((m) => ({ value: m.name, label: `Planner: ${m.name}${m.connected ? '' : ' · needs key'}`, disabled: !m.connected })),
  ];
}

export const PLANNER_TITLE = {
  ok: 'Picks the next subtask during a run',
  blocked: "This model trained without subtask prompts, so a planner can't steer it",
} as const;

export const runName = (model: string, planner: string) => model + (planner ? ' + ' + planner : '');

export interface RuleLine {
  subtask: string;
  ends: string;
  agree: string;
}

/**
 * One line per subtask of the Rules card. `agreement` is the real count of GET /api/review/agreement: of the labelled runs that
 * have the subtask, how many the rules ended within 0.3 s of the label. Until the server has said, the count is not shown.
 */
export function ruleLines(subtasks: readonly string[], agreement: readonly { subtask: string; agree: number; total: number }[] | null): RuleLine[] {
  return subtasks.map((x) => {
    const found = agreement?.find((a) => a.subtask === x);
    return { subtask: x, ends: `ends when ${RULE[x] ?? RULE_FALLBACK}`, agree: found ? `${found.agree}/${found.total} runs` : agreement ? '0/0 runs' : '' };
  });
}

/** The planner's current subtask index at tick t of a run of the given length. */
export const plannerSubtaskAt = (t: number, len: number, subtaskCount: number) =>
  Math.min(subtaskCount - 1, Math.floor((t / len) * subtaskCount * 1.15));

export const clockText = (t: number, fps: number) => {
  const s = Math.floor(t / fps);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The local calendar day, "2026-10-26". */
export const localToday = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** A pack that ran on the viewer's own day reads "Today"; every other pack keeps the day it was loaded with. */
export const dayShown = (pack: Pick<Pack, 'day' | 'date'>, today: string) => (pack.date === today ? 'Today' : pack.day);

/**
 * Index of the pack a finished run lands in for a model + planner pair, creating one when needed:
 * the current pack if it matches, else a pack that pair has not run yet or ran today, else the real
 * session for the plain model, else a new pack. Mutates `packs`.
 */
export function runPack(packs: Pack[], current: number, model: string, planner: string): number {
  const pl = planner || undefined;
  const cur = packs[current];
  if (cur && cur.model === model && cur.planner === pl && !cur.ex) return current;
  let i = packs.findIndex((p) => p.model === model && p.planner === pl && (p.pending || p.day === 'Today'));
  if (i < 0 && !pl) i = packs.findIndex((p) => p.model === model && !p.planner && !p.ex);
  if (i < 0) {
    const t = packs.find((p) => p.model === model && p.sel);
    packs.push({ ...(t ?? { base: model, recipe: '?', method: '?', sel: [], data: '', prompts: '?' }), model, planner: pl, day: 'Today', runs: [], ex: false, pending: false });
    i = packs.length - 1;
  }
  if (packs[i].pending) {
    packs[i].pending = false;
    packs[i].day = 'Today';
  }
  return i;
}

/** B11. What each mode means and which controls it hides, sentence by sentence. */
export const MODE_NOTE_PARTS = {
  drive: ['Drive: AfterShock runs your robot and records every run.'],
  log: ['Watch: your software drives, AfterShock only records.', 'Model, planner and Run controls are hidden.'],
} as const;
/** The same as one line, under the mode switch on Station and above the toolbar on Run. */
export const MODE_NOTE = { drive: MODE_NOTE_PARTS.drive.join(' '), log: MODE_NOTE_PARTS.log.join(' ') } as const;
