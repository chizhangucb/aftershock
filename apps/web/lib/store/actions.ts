import type { CritGroup, DataKind, Model, Outcome, PolicyHost, RobotId, TrainMethod, WireSetup } from '../domain';
import type { ApiPack, ApiRun, FailureEventKind } from '../contract';
import type { SubtaskAgreement } from '../domain';
import type { BulkEdit } from '../server/contract';
import type { WatchAnswer } from '../server/ingest/contract';
import type { Drag, Link, Mode, PackFacts, ReviewFilter, Theme } from './state';

/** Every way the app state changes. Screens dispatch these; nothing else writes state. */
export type Action =
  // Shell
  | { type: 'app/init'; hash: string; search: string; storedMode: string | null; storedTheme?: string | null; /** The viewer's local day, "2026-10-26". */ today: string }
  // A hash the browser moved to. For Review it may name a run and a time.
  | ({ type: 'route/set' } & Link)
  | { type: 'theme/set'; theme: Theme }
  | { type: 'mode/set'; mode: Mode }
  // Station
  | { type: 'task/rename'; task: number; name: string }
  | { type: 'task/use'; task: number }
  | { type: 'task/add' }
  | { type: 'subtask/rename'; task: number; sub: number; name: string }
  | { type: 'subtask/describe'; task: number; sub: number; desc: string }
  | { type: 'subtask/add'; task: number }
  | { type: 'subtask/remove'; task: number; sub: number }
  | { type: 'subtask/select'; task: number; sub: number }
  | { type: 'station/setRobot'; robot: RobotId }
  | { type: 'station/setPolicyHost'; host: PolicyHost }
  | { type: 'station/toggleHardware'; card: number }
  | { type: 'station/autoDetectStart' }
  | { type: 'station/autoDetectTick' }
  | { type: 'station/recordDemoStart'; task: number }
  | { type: 'station/recordDemoTick'; task: number }
  // Run
  | { type: 'crit/edit'; group: CritGroup; row: number; field: 0 | 1; text: string }
  | { type: 'crit/add'; group: CritGroup }
  | { type: 'planner/askKey'; llm: number }
  // The key goes to the server with the request and is never kept in app state.
  | { type: 'planner/saveKey'; llm: number; key: string }
  | { type: 'planner/importRules' }
  | { type: 'planner/regenerate' }
  | { type: 'planner/regenerated' }
  | { type: 'run/setModel'; model: string }
  | { type: 'run/setPlanner'; planner: string }
  | { type: 'run/setRefOpen'; open: boolean }
  | { type: 'run/start' }
  | { type: 'run/tick' }
  | { type: 'run/takeOver' }
  | { type: 'run/end' }
  | { type: 'run/autoEnd' }
  | { type: 'run/save'; outcome: Outcome; clock: string }
  // Review
  | { type: 'review/setPack'; pack: number }
  | { type: 'review/setFilter'; filter: ReviewFilter }
  | { type: 'review/select'; run: number }
  | { type: 'review/rename'; name: string }
  // Typing in the name is over; `from` is the name it had when typing began.
  | { type: 'review/renameEnd'; from: string }
  | { type: 'review/undo' }
  | { type: 'review/redo' }
  | { type: 'review/setOutcome'; outcome: Outcome }
  | { type: 'review/toggleEdit' }
  | { type: 'review/toggleInfo' }
  | { type: 'review/setDetail'; detail: boolean }
  | { type: 'review/pickReason'; reason: string }
  | { type: 'review/pickSubtask'; seg: number; name: string }
  | { type: 'review/deleteSegment'; seg: number }
  | { type: 'review/addSegment' }
  | { type: 'review/dragStart'; drag: Drag }
  | { type: 'review/dragMove'; frame: number }
  | { type: 'review/dragEnd' }
  // Review pro (B3, B7, B16)
  | { type: 'review/confirm' }
  | { type: 'review/setQuality'; quality: number | null }
  | { type: 'review/setExcluded'; run: number; excluded: boolean }
  // The split of rescue number `rescue`, moved one key press at a time; a drag goes through dragStart, dragMove and dragEnd.
  | { type: 'review/moveSplit'; rescue: number; frame: number }
  // B6. Failure events on the timeline. The page makes the id, so the reducer stays pure and the server keeps the same one.
  | { type: 'review/addEvent'; id: string; kind: FailureEventKind; frame: number }
  | { type: 'review/moveEvent'; id: string; frame: number }
  | { type: 'review/deleteEvent'; id: string }
  | { type: 'review/nextUnlabelled' }
  | { type: 'review/toggleSel'; run: number }
  // Every row shown between the anchor and `run`.
  | { type: 'review/rangeSel'; run: number }
  | { type: 'review/clearSel' }
  // One edit for every selected run. The server applies it and answers with the runs; nothing changes here before that.
  | { type: 'review/bulk'; edit: BulkEdit }
  // The open run's subtask boundaries, or the name of its segment `index`, for the selected range of run numbers.
  | { type: 'review/applyRange'; apply: { type: 'boundaries' } | { type: 'relabel'; index: number } }
  | { type: 'review/bulkUndo' }
  // Train
  | { type: 'train/setBase'; base: number }
  | { type: 'train/setMethod'; method: TrainMethod }
  | { type: 'train/setName'; name: string }
  | { type: 'train/toggleOpen'; key: string }
  | { type: 'train/pickPack'; kind: DataKind; row: number; on: boolean }
  | { type: 'train/pickRun'; kind: DataKind; row: number; run: number; on: boolean }
  // `setup` is the steps, batch size, held-out share and data options of B8; without it the server's defaults apply.
  | { type: 'train/start'; setup?: WireSetup }
  // Results
  | { type: 'results/select'; pack: number }
  | { type: 'results/toggleOpen'; pack: number }
  | { type: 'results/toggleReceipt' }
  /** B6. The team says whether every run of a model run had the same setup. */
  | { type: 'results/setSameSetup'; pack: number; sameSetup: boolean }
  | { type: 'results/setDetail'; detail: boolean }
  | { type: 'results/openRun'; pack: number; run: number }
  // Account
  | { type: 'account/requestKey' }
  | { type: 'account/newKey'; key: string }
  // Answers of the data API
  | { type: 'server/run'; run: ApiRun; ftypes: string[] }
  // What the server made of an edit this page already shows: the four-value outcome, the proposed and confirmed marks, the split.
  | { type: 'server/runMeta'; run: ApiRun }
  // Runs a bulk action or its undo changed, as the server holds them now. `bulk` is the answer of a bulk action: the ids of the runs it changed, which its Undo reverts.
  | { type: 'server/runs'; runs: ApiRun[]; bulk?: string[] }
  | { type: 'server/facts'; facts: PackFacts }
  | { type: 'server/agreement'; agreement: SubtaskAgreement[] }
  | { type: 'server/runSaved'; pack: number; e: number; packId: string; runId: string; run?: ApiRun }
  | { type: 'server/trained'; model: string; packId: string }
  // A training job failed, was cancelled or was queued again: the models and the Not run yet packs as the server lists them now.
  | { type: 'server/catalog'; models: Model[]; runModels: string[]; packs: ApiPack[] }
  // Watch mode: what a poll of the logger's arrivals answered, and the end of the moment an arrival shows on Run's pill
  | ({ type: 'server/watch' } & WatchAnswer)
  | { type: 'watch/arrivalShown' };

export type ActionType = Action['type'];
