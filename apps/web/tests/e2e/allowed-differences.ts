/**
 * The one list of places where the app differs from the prototype on purpose (standing order 14, from ticket T4 on).
 * The screenshot comparison reads nothing else: a token entry renders the prototype with the app's value of each named token,
 * and a mask entry hides the same box on both targets. Everything outside a mask still has to match at the unchanged pass rule.
 * tests/unit/allowed-differences.test.ts fails on a mask or an override that is not listed here, and on an entry without a SPEC B item.
 */
export type Scheme = 'light' | 'dark';
export type Width = 1920 | 1280 | 390;
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Common {
  /** A state name of states.ts, `header on <route>`, `@<screen>` for every state of that screen, or `*` for every state behind the gate. */
  state: string;
  /** Missing: every viewport, every scheme. */
  viewport?: Width;
  scheme?: Scheme;
  /** The SPEC section B item that asks for the difference. */
  spec: `B${number}`;
  /** One line. */
  reason: string;
  /** The behavior test of the changed region, as `<spec file> › <test title>`. */
  proof: string;
}

/** The prototype is rendered with the app's value of these tokens, so a palette change is compared like for like. */
export type TokenDifference = Common & { kind: 'token'; tokens: string[] };

/**
 * One element of the app that the prototype does not have, or has differently. `box` runs in the page of either target and
 * returns where that element sits in the viewport, from elements both targets have; null where the state does not show it.
 * It must be self-contained: it is sent to the browser as source. The `allowed` project fails when the box is not the element's own.
 */
export type MaskDifference = Common & { kind: 'mask'; selector: string; box: () => Rect | null };

export type AllowedDifference = TokenDifference | MaskDifference;

export const ALLOWED_DIFFERENCES: AllowedDifference[] = [
  {
    kind: 'token',
    state: '*',
    tokens: ['--ink-3'],
    spec: 'B10',
    reason: 'Muted text was 3.16 to 1 on white and 4.07 to 1 on the dark selected row; it is now at least 4.5 to 1 on every surface in both themes.',
    proof: 'review-pro.behavior.spec.ts › muted text on Review reaches 4.5 to 1 on every surface it sits on, in both themes',
  },
  {
    kind: 'token',
    state: '*',
    scheme: 'light',
    tokens: ['--ok'],
    spec: 'B10',
    reason: 'Green text, as on the Success button, was 4.38 to 1 on white and 3.84 to 1 on its own tint; it is now at least 4.5 to 1 on both.',
    proof: 'review-pro.behavior.spec.ts › Success and Fail read at 4.5 to 1 or better, plain and selected, in both themes',
  },
  {
    kind: 'mask',
    state: '*',
    selector: '#theme',
    spec: 'B9',
    reason: 'The header gains the theme button, in the gap after the nav, or at the right of the logo row on a phone; nothing else in the header moves.',
    proof: 'theme.behavior.spec.ts › the theme button goes from System to Light to Dark, is kept in this browser, and moves nothing else in the header',
    box: () => {
      const size = 24;
      const phone = innerWidth <= 760;
      const anchor = document.querySelector(phone ? 'header .me' : 'header nav')?.getBoundingClientRect();
      if (!anchor) return null;
      return { x: phone ? innerWidth - 16 - size : anchor.right + 2, y: anchor.top + anchor.height / 2 - size / 2, width: size, height: size };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#rmeta',
    spec: 'B3',
    reason: 'The control row gains the frame number, the speed and the shortcut button next to the time; on a phone it is one line under the row.',
    proof: 'review-pro.behavior.spec.ts › the frame number and the speed sit next to the time and follow the player',
    box: () => {
      const play = document.getElementById('play')?.getBoundingClientRect();
      const time = document.getElementById('rt')?.getBoundingClientRect();
      const row = document.getElementById('play')?.parentElement?.getBoundingClientRect();
      if (!play?.width || !time || !row) return null;
      if (innerWidth <= 760) return { x: row.left, y: row.bottom, width: 132, height: 14 };
      return { x: time.right + 10, y: play.top + play.height / 2 - 15, width: 132, height: 30 };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#charts',
    spec: 'B3',
    reason: 'The stage ends with the joint charts; a run without stored frames, which is every run of these states, has one muted line there.',
    proof: 'review-pro.behavior.spec.ts › a run without stored frames has one muted line where the charts go',
    box: () => {
      const stage = document.querySelector('#v-review .stage');
      const above = [...(stage?.children ?? [])].filter((el) => !['charts', 'rsplit', 'revents'].includes(el.id) && el.tagName !== 'DIALOG' && el.getBoundingClientRect().height > 0).at(-1);
      const last = above?.getBoundingClientRect();
      if (!last) return null;
      // With the editor open, the recovery and correction box of B16 (on a rescued run) and the failure events box of B6 sit between the editor and the charts.
      const editing = above?.id === 'editp';
      const rescues = editing ? document.querySelectorAll('#ldrive .sg.e').length : 0;
      const events = editing ? 62 + 24 * (document.querySelectorAll('#lanes .emark').length + 1) + 14 : 0;
      return { x: last.left, y: last.bottom + 14 + (rescues ? 62 + 48 * rescues + 14 : 0) + events, width: last.width, height: 18 };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#rchips',
    spec: 'B15',
    reason: 'The filter chips are All, Autonomous, Helped and Failed, then Suspect and Flagged, on the one line the three chips had; the line scrolls sideways, and on a phone it starts with Select, which picks runs by touch.',
    proof: 'review-labels.behavior.spec.ts › the filter chips are All, Autonomous, Helped and Failed with the counts of the server, then Suspect and Flagged',
    box: () => {
      const chips = document.querySelector('#rlist .chips')?.getBoundingClientRect();
      return chips?.width ? { x: chips.left, y: chips.top, width: chips.width, height: chips.height } : null;
    },
  },
  {
    kind: 'mask',
    state: 'review rescued filter',
    selector: '#rempty',
    spec: 'B15',
    reason: 'The chip the prototype calls Rescued is Helped: it lists runs completed with help, and the seed has none, so the list under the header is one line where the nine rescued and failed runs were.',
    proof: 'review-labels.behavior.spec.ts › Helped lists the runs completed with help, and a filter with no runs says so',
    box: () => {
      const list = document.getElementById('rlist');
      const head = list?.querySelector('.lhead')?.getBoundingClientRect();
      const box = list?.getBoundingClientRect();
      if (!list || !head?.width || !box) return null;
      return { x: box.left, y: head.bottom, width: list.clientWidth, height: box.bottom - head.bottom };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#rsaved',
    spec: 'B3',
    reason: 'The control row says Saving or Saved, in the flexible gap after the frame number; on a phone it is at the right end of the line under the row.',
    proof: 'review-labels.behavior.spec.ts › the control row says Saving while a change is on its way and Saved once the server has it',
    box: () => {
      const play = document.getElementById('play')?.getBoundingClientRect();
      const time = document.getElementById('rt')?.getBoundingClientRect();
      const row = document.getElementById('play')?.parentElement?.getBoundingClientRect();
      if (!play?.width || !time || !row) return null;
      if (innerWidth <= 760) return { x: row.right - 64, y: row.bottom, width: 64, height: 14 };
      return { x: time.right + 152, y: play.top + play.height / 2 - 12, width: 64, height: 24 };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#lsplit',
    spec: 'B16',
    reason: 'A rescue with a recovery part has a 2 px line in the drive lane where recovery ends and correction starts, which is the first subtask boundary inside the rescue until someone moves it.',
    proof: 'review-labels.behavior.spec.ts › the drive lane marks where a rescue turns from recovery into correction, and the tooltips name both parts',
    box: () => {
      const lane = document.getElementById('ldrive')?.getBoundingClientRect();
      const rescue = document.querySelector('#ldrive .sg.e')?.getBoundingClientRect();
      if (!lane?.width || !rescue) return null;
      const inside = [...document.querySelectorAll('#ltask .sg')].map((el) => el.getBoundingClientRect().left).filter((x) => x > rescue.left + 0.01 && x < rescue.right - 0.01);
      return inside.length ? { x: Math.min(...inside) - 1, y: lane.top, width: 2, height: lane.height } : null;
    },
  },
  {
    kind: 'mask',
    state: 'review with segment editor open',
    selector: '#rsplit',
    spec: 'B16',
    reason: 'Under the segment editor of a rescued run a box lists Recovery and Correction of each rescue: 62 px and 48 px for each rescue.',
    proof: 'review-labels.behavior.spec.ts › the editor lists Recovery and Correction of each rescue, and the split moves by dragging and by the arrow keys',
    box: () => {
      const editor = document.getElementById('editp')?.getBoundingClientRect();
      const rescues = document.querySelectorAll('#ldrive .sg.e').length;
      return editor?.height && rescues ? { x: editor.left, y: editor.bottom + 14, width: editor.width, height: 62 + 48 * rescues } : null;
    },
  },
  {
    kind: 'mask',
    state: 'review with segment editor open',
    selector: '#revents',
    spec: 'B6',
    reason: 'Under the segment editor, and under the recovery and correction box of a rescued run, a box lists the failure events on the timeline and places new ones: 86 px, and 24 px for each event.',
    proof: 'review-events.behavior.spec.ts › failure events are placed at the play-head, shown as marks above the lanes, moved by dragging and with the arrow keys, and deleted',
    box: () => {
      const editor = document.getElementById('editp')?.getBoundingClientRect();
      if (!editor?.height) return null;
      const rescues = document.querySelectorAll('#ldrive .sg.e').length;
      const events = document.querySelectorAll('#lanes .emark').length;
      return { x: editor.left, y: editor.bottom + 14 + (rescues ? 62 + 48 * rescues + 14 : 0), width: editor.width, height: 62 + 24 * (events + 1) };
    },
  },
  {
    kind: 'mask',
    state: '@review',
    selector: '#rquality',
    spec: 'B3',
    reason: 'The details drawer ends with the 1 to 5 quality and the Exclude from packs button, in a box 88 px tall under the list of facts.',
    proof: 'review-labels.behavior.spec.ts › quality is set with the keys 1 to 5 and in the details drawer, and a run is excluded from packs in one click',
    box: () => {
      const list = document.querySelector('#drawer dl');
      const facts = list?.getBoundingClientRect();
      // Under the list by its own bottom margin and the drawer's 10 px gap.
      return list && facts?.width ? { x: facts.left, y: facts.bottom + parseFloat(getComputedStyle(list).marginBottom) + 10, width: facts.width, height: 88 } : null;
    },
  },
  {
    kind: 'mask',
    state: '@train',
    selector: '#tcloudnote',
    spec: 'B4',
    reason: 'The Full fine-tune card of pi0.5 no longer says it rents a cloud GPU: it says what it needs and shows the rental as a button that is off, in the box the old sentence had.',
    proof: 'train-jobs.behavior.spec.ts › the cloud GPU rental is a button that is off, and the Full fine-tune card keeps its size',
    box: () => {
      const note = document.querySelector('#tmeth [data-m="full"] .twarn')?.getBoundingClientRect();
      return note?.width ? { x: note.left, y: note.top, width: note.width, height: note.height } : null;
    },
  },
  {
    kind: 'mask',
    state: 'train after pressing Train',
    selector: '#tjob',
    spec: 'B4',
    reason: 'The green notice becomes the head of a live card: under it a box says where the job is, 140 px tall while it waits, 200 px on a phone.',
    proof: 'train-jobs.behavior.spec.ts › a job that waits says why in a box of a fixed height, with the command that starts a runner',
    box: () => {
      const notice = document.querySelector('#made .done')?.getBoundingClientRect();
      return notice?.width ? { x: notice.left, y: notice.bottom + 8, width: notice.width, height: innerWidth <= 760 ? 200 : 140 } : null;
    },
  },
  {
    kind: 'mask',
    state: '@train',
    selector: '#topts',
    spec: 'B8',
    reason: 'The screen ends with one row, 44 px tall, that opens to the estimate before Train and to the data options; it sits under the notice and its card, or under the output row.',
    proof: 'train-jobs.behavior.spec.ts › the estimate row opens to each number with its reason and to the data options, and the count follows the options',
    box: () => {
      const made = document.getElementById('made')?.getBoundingClientRect();
      const notice = document.querySelector('#made .done')?.getBoundingClientRect();
      if (!made?.width) return null;
      const phone = innerWidth <= 760;
      const top = notice ? notice.bottom + 8 + (phone ? 200 : 140) : made.top;
      return { x: made.left, y: top + (phone ? 22 : 28), width: made.width, height: 44 };
    },
  },
  {
    kind: 'mask',
    state: '@run',
    selector: '#rconn',
    spec: 'B5',
    reason: 'In Drive mode the camera panel has the runner button at its top centre, 176 by 24 px, drawn over the video; nothing else on the screen moves.',
    proof: 'run-runner.behavior.spec.ts › the runner button on the video opens the dialog, and the address and the token stay in this browser',
    box: () => {
      const cam = document.querySelector('#v-run .cam')?.getBoundingClientRect();
      if (!cam?.width || document.documentElement.dataset.mode === 'log') return null;
      return { x: cam.left + cam.width / 2 - 88, y: cam.top + 10, width: 176, height: 24 };
    },
  },
  ...[0, 1, 2, 3].map(
    (line): MaskDifference => ({
      kind: 'mask',
      state: '@run',
      selector: `#ragree${line}`,
      spec: 'B7',
      reason: `The count at the right of rule line ${line + 1} is the real agreement between the rules and the labelled runs, not the prototype's fixed number.`,
      proof: 'review-labels.behavior.spec.ts › the Rules card shows the agreement the server counted, and it follows a moved boundary',
      // Sent to the browser as source, so the line number is written into it.
      box: new Function(
        `const el = document.querySelectorAll('#plan .prl li small')[${line}]; const cell = el?.getBoundingClientRect();
         return el?.closest('details')?.open && cell?.width ? { x: cell.left, y: cell.top, width: cell.width, height: cell.height } : null;`,
      ) as () => Rect | null,
    }),
  ),
  ...[0, 1, 2, 3].map(
    (row): MaskDifference => ({
      kind: 'mask',
      state: '@results',
      selector: `#xrate${row}`,
      spec: 'B6',
      reason: `The rate of model run ${row + 1} in the list is no longer a bare percent: the count sits under it and the range is drawn under that, in a box 38 px square at the right end of the row.`,
      proof: 'results-v2.behavior.spec.ts › the list gives each rate its count and its range, and lists model runs by day',
      // Sent to the browser as source, so the row number is written into it.
      box: new Function(
        `const row = document.querySelectorAll('#xlist .xhead')[${row}];
         const head = row?.getBoundingClientRect();
         // A model run that has not run yet has no rate on either target.
         return head?.width && row.querySelector('.xrate') ? { x: head.right - 4 - 38, y: head.top + head.height / 2 - 19, width: 38, height: 38 } : null;`,
      ) as () => Rect | null,
    }),
  ),
  {
    kind: 'mask',
    state: '@results',
    selector: '#xmore',
    spec: 'B15',
    reason: 'Under the two cards of a model run with runs there is one box, 520 px tall, with a tab for each of outcomes, progress, rescues, failures, compare, A/B, smoothness and the viewer command, and the report export.',
    proof: 'results-v2.behavior.spec.ts › Outcomes shows the three outcomes and the intervention rate, each with its count and range',
    box: () => {
      const card = [...document.querySelectorAll('#xstage > .xcard')].at(-1)?.getBoundingClientRect();
      // On a phone the stage is its own step; in the list step it has no box.
      return card?.width ? { x: card.left, y: card.bottom + 14, width: card.width, height: 520 } : null;
    },
  },
  {
    kind: 'mask',
    state: '@station',
    selector: '#modenote',
    spec: 'B11',
    reason: 'One muted line under the mode switch says what the mode means, in the gap the prototype has there: 16 px tall, 22 px on a phone, where it takes two lines.',
    proof: 'mode-note.behavior.spec.ts › Station and Run say in one line what the mode means and which controls it hides',
    box: () => {
      const bar = document.querySelector('#v-station .modebar')?.getBoundingClientRect();
      if (!bar?.width) return null;
      const phone = innerWidth <= 760;
      return { x: bar.left, y: bar.bottom + (phone ? 0 : 3), width: bar.width, height: phone ? 22 : 16 };
    },
  },
  {
    kind: 'mask',
    state: '@run',
    selector: '#runnote',
    spec: 'B11',
    reason: 'The same line on Run, above the toolbar: 16 px tall, and on a phone 14 px tall with its first sentence only, inside the padding the screen already has.',
    proof: 'mode-note.behavior.spec.ts › Station and Run say in one line what the mode means and which controls it hides',
    box: () => {
      const live = document.querySelector('#v-run .live')?.getBoundingClientRect();
      if (!live?.width) return null;
      return innerWidth > 760 ? { x: live.left, y: live.top - 20, width: live.width, height: 16 } : { x: live.left, y: live.top - 15, width: live.width, height: 14 };
    },
  },
  {
    kind: 'mask',
    state: '@run',
    viewport: 390,
    selector: '#runnote-b',
    spec: 'B11',
    reason: 'On a phone in Watch mode the second sentence, which says which controls are hidden, sits under the last panel, 14 px tall, inside the padding.',
    proof: 'mode-note.behavior.spec.ts › on a phone the line on Run is two pieces inside the padding, and the page is no longer than before',
    box: () => {
      const live = document.querySelector('#v-run .live')?.getBoundingClientRect();
      return live?.width && document.documentElement.dataset.mode === 'log' ? { x: live.left, y: live.bottom + 1, width: live.width, height: 14 } : null;
    },
  },
  {
    kind: 'mask',
    state: '@run',
    scheme: 'dark',
    selector: '#lrun',
    spec: 'B9',
    reason: 'In dark the label of the filled Run button is the dark background color, not white, which was 2.66 to 1 on the dark accent; the button keeps its fill, size and place.',
    proof: 'contrast.behavior.spec.ts › the label of a filled button is at least 4.5 to 1 on its fill in both themes: Run, Train and Start',
    box: () => {
      const button = document.getElementById('lrun')?.getBoundingClientRect();
      return button?.width ? { x: button.left, y: button.top, width: button.width, height: button.height } : null;
    },
  },
  {
    kind: 'mask',
    state: '@train',
    scheme: 'dark',
    selector: '#create',
    spec: 'B9',
    reason: 'In dark the label of the filled Train button is the dark background color, not white, for the same reason as the Run button.',
    proof: 'contrast.behavior.spec.ts › the label of a filled button is at least 4.5 to 1 on its fill in both themes: Run, Train and Start',
    box: () => {
      const button = document.getElementById('create')?.getBoundingClientRect();
      return button?.width ? { x: button.left, y: button.top, width: button.width, height: button.height } : null;
    },
  },
  {
    kind: 'mask',
    state: 'gate',
    scheme: 'dark',
    selector: '#enter',
    spec: 'B9',
    reason: 'In dark the label of the Enter button of the password gate is the dark background color, not white, for the same reason as the Run button.',
    proof: 'contrast.behavior.spec.ts › the Enter button of the gate is at least 4.5 to 1 in both themes',
    box: () => {
      const button = document.querySelector('form[action="/__login"] button')?.getBoundingClientRect();
      return button?.width ? { x: button.left, y: button.top, width: button.width, height: button.height } : null;
    },
  },
  {
    kind: 'mask',
    state: 'run in progress',
    selector: '#lpill',
    spec: 'B10',
    reason: 'The Policy and Human pills over the camera have black text, not white, which was 4.0 to 1 on the blue and 2.4 to 1 on the orange; the pill lies inside the camera picture, which SPEC D.2 already hides.',
    proof: 'contrast.behavior.spec.ts › the Policy and Human pills over the camera read at 4.5 to 1 or better in both themes',
    box: () => {
      const pill = document.getElementById('lpill');
      const box = pill?.getBoundingClientRect();
      return pill && box?.width && (pill.classList.contains('b') || pill.classList.contains('e')) ? { x: box.left, y: box.top, width: box.width, height: box.height } : null;
    },
  },
];
