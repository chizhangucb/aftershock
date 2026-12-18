import type { CritGroup, CritRow, DemoPack, Model, ModelFamily, PlannerSetup, PolicyHost, RobotId, Task, TrainMethod } from './types';

export const STATION_ID = 'so101-01';
export const DEMO_MEDIA = 'img/demo_t0';

export const seedTasks = (): Task[] => [
  {
    name: 'Pick up the tube by the cap and lift it',
    inUse: true,
    demo: DEMO_MEDIA,
    subtasks: [
      { name: 'reach', desc: 'Move the open gripper over the tube until the cap is between the fingers.' },
      { name: 'grasp', desc: 'Close the gripper on the cap so the tube is held firmly.' },
      { name: 'lift', desc: 'Raise the tube straight up, clear of the table.' },
      { name: 'hold', desc: 'Keep the tube up and steady for about 2 seconds.' },
    ],
  },
  {
    name: 'Put the tube back in the rack',
    inUse: false,
    demo: '',
    subtasks: [
      { name: 'reach', desc: 'Move the open gripper to the tube on the table.' },
      { name: 'grasp', desc: 'Close the gripper on the cap and lift the tube a little.' },
      { name: 'carry', desc: 'Carry the tube over an empty slot in the rack.' },
      { name: 'place', desc: 'Lower the tube into the slot and open the gripper.' },
    ],
  },
];

export const newTask = (): Task => ({
  name: 'Describe the task in plain words',
  inUse: false,
  demo: '',
  subtasks: [
    { name: 'reach', desc: 'Move the open gripper to the object.' },
    { name: 'grasp', desc: 'Close the gripper on the object.' },
  ],
});

export const NEW_SUBTASK = { name: 'new subtask', desc: 'Describe what the arm does in this step.' } as const;

export const ROBOTS: Record<RobotId, { name: string; note: string }> = {
  so101: { name: 'SO-101', note: '' },
  koch: { name: 'Koch v1.1', note: 'Supported by LeRobot, not tested on a station yet.' },
  piper: { name: 'AgileX Piper', note: 'Supported by LeRobot over a CAN adapter, not tested on a station yet.' },
  other: { name: 'Your robot', note: 'Connect it with a LeRobot robot config, or let your agent write one.' },
};
export const ROBOT_NOTE_SUFFIX = ' Plug it in and pick Auto setup.';

/** Chip labels in the Setup menu, in menu order. The "other" chip reads "Other" while ROBOTS.other.name reads "Your robot". */
export const ROBOT_CHIPS: { id: RobotId; label: string }[] = [
  { id: 'so101', label: 'SO-101' },
  { id: 'koch', label: 'Koch v1.1' },
  { id: 'piper', label: 'AgileX Piper' },
  { id: 'other', label: 'Other' },
];
export const POLICY_HOSTS: { id: PolicyHost; label: string }[] = [
  { id: 'local', label: "This computer's GPU" },
  { id: 'server', label: 'A model server' },
  { id: 'api', label: 'A hosted API' },
];

export interface HardwareCard {
  title: string;
  model: string;
  img: string;
  arm: boolean;
  drive: string;
  log: string;
}
export const HARDWARE: HardwareCard[] = [
  { title: 'Robot arm', model: 'SO-101', img: 'img/st_arm.png', arm: true, drive: 'usbmodem5C821079501 · claude_follower', log: 'from logger · 6 joints · follower' },
  { title: 'Leader arm', model: 'SO-101', img: 'img/st_leader.png', arm: true, drive: 'usbmodem5C821091741 · claude_leader', log: 'from logger · expert input' },
  { title: 'Top camera', model: 'Acer A610', img: 'img/st_top.jpg', arm: false, drive: 'camera 2 · 640×480', log: 'from logger · images.top · 640×480' },
  { title: 'Side camera', model: 'C920', img: 'img/st_side.jpg', arm: false, drive: 'camera 0 · 640×480', log: 'from logger · images.side · 640×480' },
  { title: 'Wrist camera', model: 'icspring', img: 'img/st_wrist.jpg', arm: false, drive: 'camera 1 · 640×480', log: 'from logger · images.wrist · 640×480' },
];

export const MODE_TIPS = {
  drive: 'Aftershock runs your robot and records every run.',
  log: 'Aftershock connects to your existing system and only records.',
} as const;

export const LOGGER_SNIPPET = `pip install aftershock-logger

from aftershock import Logger
log = Logger(station="so101-01")

# once per control step
log.frame(obs, sent_action,
          driver="policy",  # or "human"
          policy_action=a_policy)
log.end(outcome="success")`;

export const AUTO_DETECT_SECONDS = 6;
export const autoDetectText = (n: number) => (n > 0 ? `Move the leader arm by hand now · ${n}` : 'Set up. Found 2 arms and 3 cameras.');
export const RECORD_DEMO_COUNT = 3;
export const recordDemoText = (n: number) => `Move the leader arm now · ${n}`;

export const seedCrit = (): Record<CritGroup, CritRow[]> => ({
  cstep: [
    ['Stuck', 'The arm stops making progress, for example hovering over the tube without closing, for 10 s.'],
    ['Too long', 'The pick is still not done after about 30 s.'],
  ],
  cok: [
    ['Grip', 'The gripper closes on the tube body, about a third of the way down from the cap.'],
    ['Lift', 'The tube comes up off the table, about 3.5 cm.'],
    ['Hold', 'It stays up for 2 s without slipping.'],
  ],
});
export const NEW_CRIT: CritRow = ['New', 'Describe it in plain words'];

export const seedPlanner = (): PlannerSetup => ({
  llm: [
    { name: 'Gemini Flash', connected: true, cost: '~$1/h' },
    { name: 'Claude Haiku', connected: false, cost: '~$3/h' },
    { name: 'GPT mini', connected: false, cost: '~$1/h' },
  ],
  keyFor: null,
  rules: 'agent',
  gen: false,
});

/** Per-subtask planner rule: [what ends the subtask, labeled runs it agrees with]. */
export const RULE: Record<string, string> = {
  reach: 'the gripper is open and within 2 cm of the cap',
  grasp: 'the gripper holds at 22 to 28% for 0.3 s',
  lift: 'the wrist is 5 cm above where it grasped',
  hold: '2 s pass with the gripper still at 22 to 28%',
};
export const RULE_FALLBACK = 'the gripper and joints settle for 0.5 s';

export const RUN_MODELS = ['pi0.5 LoRA v2', 'smolvla_100_dagger', 'smolvla_100'];
export const WATCH_MODEL = 'pi0.5 LoRA v2';
export const WATCH_PLANNER = 'Rules';

export const FTYPES = ['Grasp slip', 'No grasp', 'Dropped after lift', "Can't reach"];
export const FTYPE_BY_SUBTASK: Record<string, string> = {
  reach: "Can't reach",
  grasp: 'No grasp',
  lift: 'Grasp slip',
  hold: 'Dropped after lift',
};

export const seedModels = (): Model[] => [
  { name: 'pi0.5 LoRA v2', fam: 'pi0.5', cur: true },
  { name: 'pi0.5 LoRA v1b', fam: 'pi0.5' },
  { name: 'pi0.5', fam: 'pi0.5', base: true },
  { name: 'SmolVLA', fam: 'SmolVLA', base: true },
  { name: 'Dream-1', fam: 'Dream-1', base: true },
];

export const WARN: Record<ModelFamily, Record<TrainMethod, string>> = {
  'pi0.5': { full: 'Needs over 70 GB of GPU memory. Two 5090s are not enough, so this rents a cloud GPU.', lora: '' },
  SmolVLA: { full: '', lora: '' },
  'Dream-1': { full: 'Runs on Dream Labs · $200 a job', lora: 'Dream Labs offers full fine-tune only, so this needs the weights on your own GPUs.' },
};

/**
 * B4. No cloud GPU is rented. Where the prototype says a full fine-tune of pi0.5 "rents a cloud GPU", the card says what it needs
 * and shows the rental as a button that is off.
 */
export const CLOUD_OFF = {
  family: 'pi0.5' as ModelFamily,
  method: 'full' as TrainMethod,
  text: 'Needs over 70 GB of GPU memory.',
  button: 'Rent a cloud GPU: off',
  title: 'Renting a cloud GPU is switched off. AfterShock rents nothing; a job trains on the machine your runner runs on.',
};

export const TRAIN_METHODS: { id: TrainMethod; name: string; sub: string }[] = [
  { id: 'full', name: 'Full fine-tune', sub: 'Updates every weight' },
  { id: 'lora', name: 'LoRA', sub: "Trains a small adapter with the base model's weights frozen" },
];

export const DEMO_LEN = [1290, 450, 630, 300, 570, 465, 330, 780, 510, 405, 390, 450, 600, 570, 420, 870, 720, 630, 720, 510];
const EXAMPLE_DEMO_LEN = [480, 520, 610, 390, 450, 700, 560, 430];

export const seedDemos = (): DemoPack[] => [
  { model: 'Leader arm demos', day: 'Oct 28', lab: true, runs: DEMO_LEN.map((n, e) => ({ e, n, tr: true })) },
  { model: 'Leader arm demos', day: 'Oct 21', ex: true, runs: EXAMPLE_DEMO_LEN.map((n, e) => ({ e, n, tr: false })) },
];

export const ACCOUNT = {
  company: 'Chad Tube Pick',
  key: 'aftr_••••••••3f9c',
  keyNote: 'shown once',
  newKeyNote: 'copy it now, it is shown once',
  mcpCommand: 'claude mcp add --transport http aftershock https://mcp.aftershock.dev --header "Authorization: Bearer YOUR_KEY"',
} as const;

/** A station name is what a logger passes as `Logger(station=...)`: letters, digits, dot, dash and underscore, up to 40. */
export const STATION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const STATION_NAME_RULE = 'A station name is 1 to 40 letters, digits, dots, dashes or underscores, and starts with a letter or digit.';
