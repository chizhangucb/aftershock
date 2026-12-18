# aftershock-runner

A program you start on your own machine. It does two separate jobs for AfterShock.

- `aftershock-runner train` asks AfterShock for training jobs, builds the dataset, trains, and reports
  progress and the checkpoint. Nothing is rented: it trains on the machine it runs on.
- `aftershock-runner drive` serves the local control and video endpoints the Run screen talks to, on a robot
  or on a replay that says it is a replay.
- `aftershock-runner doctor` prints what the machine has.

## What has run and what has not

| Part | Status |
| --- | --- |
| `train` with the `lerobot` backend (SmolVLA) | Run for real on CPU with lerobot 0.7.0: a fine-tune from `lerobot/smolvla_base`, checkpoint loaded afterwards. |
| `train` with the `openpi` backend (pi0.5) | **Never run.** Command construction and output parsing only, tested against hand-written output. See `backends/openpi.py`. |
| The job API (`register`, `claim`, `events`, the dataset listing) | Run against the AfterShock server (`next start`, Postgres, fs file store): one real SmolVLA fine-tune of 60 steps on CPU from claim to `done`, and one job whose runner was killed, went back to the queue when its lease lapsed and was finished by the next claim. Also tested against `tests/job_api_double.py`, a test double written from the protocol contract. |
| `drive --replay` | Run for real, from the Run screen in a browser: recorded episodes played back, video served, pause, takeover with the sync, handback and end, each run uploaded and opened in Review marked REPLAY. It is a replay, not a rollout on a robot. |
| Subtasks of a driven run | Protocol only, with two sources that are not a planner: a replayed recording that carries its own subtask column, and a scripted plan (`--plan`). Both run for real with `drive --replay` from the Run screen into Review. No planner runs in the runner, no lerobot checkpoint says its subtask, and nothing here was run on a robot. |
| `drive` on an SO-101 | **Untested on hardware.** The adapter in `drive/lerobot_robot.py` was written from lerobot's source and tested with fakes. No motor has moved. |
| Rescue weights in the loss (`weighted_train.py`) | Run for 3 steps on CPU on real frames with a made-up takeover; lerobot logged its weighted loss. Not run for a full fine-tune. |

## Install

lerobot needs Python 3.12 or newer. Install CPU or CUDA torch first, then:

```
pip install aftershock-logger aftershock-runner            # drive --replay, doctor
pip install "aftershock-runner[smolvla]"                   # adds lerobot-train with SmolVLA
pip install "aftershock-runner[robot]"                     # adds the Feetech motor support for an SO-101
```

Neither package is on PyPI yet. Until they are, build the wheels from this repository with `uv build`
in `packages/logger-py` and `packages/runner-py` and install both files.

Run as written on 2026-11-13:

```
(cd packages/logger-py && uv build --out-dir ../../wheels) && (cd packages/runner-py && uv build --out-dir ../../wheels)
uv venv --python 3.12 && . .venv/bin/activate
uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
uv pip install wheels/aftershock_logger-0.1.0-py3-none-any.whl wheels/aftershock_runner-0.1.0-py3-none-any.whl
aftershock-runner doctor                                   # prints the GPU, free memory and which backends can run
```

`doctor` says so in words when a backend cannot run, for example "lerobot-train is installed without the SmolVLA
extras", with the command that adds them.

The runner talks to the server through the logger's client, so it reads the same variables: `AFTERSHOCK_URL`,
`AFTERSHOCK_API_KEY` and, for a deployment behind Vercel Deployment Protection, `VERCEL_AUTOMATION_BYPASS_SECRET`.
That last value goes to the server's own origin only: never to the file storage, and the local endpoints of
`drive` on 127.0.0.1 neither send nor read it.

## Train

```
export AFTERSHOCK_URL=https://your-aftershock AFTERSHOCK_API_KEY=aftr_...
aftershock-runner doctor
aftershock-runner train            # polls until stopped
aftershock-runner train --once     # runs one job, exits 0 when it ended done
```

A job goes `claimed -> preparing -> training -> done`, or to `failed` with a reason in words. A job that
AfterShock cancels is stopped and reported as failed with "The job was cancelled from AfterShock.".

A claimed job is leased for 120 seconds and every event renews the lease. The runner sends an event at
least every 30 seconds, also while a model loads or video is encoded. Each event has a client id and the
next sequence number and is written to `~/.aftershock/runner/jobs/<job>.json` before it is sent. A lost
answer is followed by the same event again. If the runner is stopped or crashes, the next start sends a
final event that was on its way, and fails every other unfinished job with "The runner was stopped while
the job was training. The job did not finish. Queue it again.". Training is not resumed.

A job's files stay under `~/.aftershock/runner/work/<job id>`: `data/` holds the built datasets and `output/`
is lerobot's output directory. The checkpoint reported to AfterShock is `output/checkpoints/last/pretrained_model`.
Nothing is deleted for you; remove `data/` when you no longer need it.

### The memory guard

It runs before anything is downloaded and reads free memory from `nvidia-smi`. Its sentences are fixed:

- pi0.5, full fine-tune, less than 70 GB free on the emptiest GPU: "A full fine-tune of pi0.5 needs over
  70 GB of free GPU memory. This machine has N GB free. Use LoRA, or a larger GPU." N is rounded down.
- pi0.5, LoRA, with `--openpi-framework pytorch`: "LoRA for pi0.5 is JAX only in openpi."
- SmolVLA with no GPU is allowed, with the line "This machine has no GPU. SmolVLA will train on the CPU,
  which is slow."

### Data options

The runner downloads each run's `frames.parquet` and camera videos from the job's export listing and writes
a LeRobotDataset v3 with `aftershock.export.write_dataset`, the SDK's export code.

- Runs marked `excluded` are left out.
- `trim_before_takeover_s` drops the policy-driven frames in that many seconds before each takeover.
- `include_recovery: false` drops the frames of recovery segments.
- A run with frames dropped in the middle becomes one episode per kept stretch, so that no action chunk
  spans a cut. The episode count in the report counts those stretches.
- `drop_intervention` leaves the `intervention` column out.
- Every frame gets a `sample_weight` column: `rescue_weight` on human-driven frames, 1 elsewhere.
- The last `ceil(holdout_fraction * n)` demo episodes are held out into a second dataset and never trained on.
  At least one episode always stays in training.

lerobot 0.7.0 trains with per-sample weights but only reads them from its own RA-BC weighter. When
`rescue_weight` is not 1, the runner therefore starts training through `python -m aftershock_runner.weighted_train`,
which is `lerobot-train` with a weighter that reads the `sample_weight` column. With `rescue_weight` 1 the plain
`lerobot-train` runs.

### The validation number

After training, the checkpoint is loaded with the loader `lerobot-rollout` uses and asked for one action on
each of up to 16 held-out frames, spread evenly. `val_action_error` is the mean absolute difference between
that action and the recorded one, over all joints, in the units of the dataset's action column. It is an
open-loop, one-step number. It does not say whether a rollout succeeds. openpi jobs report no validation number.

### Cameras and the base model

`lerobot/smolvla_base` names its camera inputs `camera1`, `camera2`, `camera3`. When a dataset's cameras have
other names, the runner passes `--rename_map`, feeding the dataset's cameras in name order to the base
model's free inputs, and says so in the job log. A rollout of the resulting checkpoint needs the same
`--rename_map`; `lerobot-train` stores it in the checkpoint's `train_config.json`.

### openpi (not run)

For pi0.5 the runner needs `--openpi-dir` (your checkout), `--openpi-config` (the name of a `TrainConfig`
in it) and `--openpi-repo-id` (the LeRobot `repo_id` that config's data config reads), because openpi takes
its data mapping from Python code. The runner writes the job's dataset under that `repo_id` in a private
`HF_LEROBOT_HOME`, then runs `uv run scripts/compute_norm_stats.py --config-name <config>` and
`uv run scripts/train.py <config> --exp-name=<model> --overwrite` as the openpi README documents. This path
has never been executed.

## Drive

```
aftershock-runner drive --origin https://your-aftershock --station so101-01 --replay /path/to/lerobot_dataset
aftershock-runner drive --origin https://your-aftershock --station so101-01 \
    --robot-port /dev/ttyACM0 --leader-port /dev/ttyACM1 --camera top=0 --checkpoint "pick-place r2=/path/to/pretrained_model"
```

It listens on `127.0.0.1:8642` and prints a session token. On the Run screen, press "Runner: not connected" on
the video and paste the address and the token there. They are kept in that browser only. Every call needs the
token, as `Authorization: Bearer <token>` or as `?token=<token>` (an `<img>` element cannot send a header, so
the video stream uses the query form). Cross-origin calls are answered for the `--origin` address only.

The runner drives the arm of the one station named with `--station`. `/status` says which, as `station`, and
every `POST` must name it in the `X-AfterShock-Station` header: a call that names another station, or none, is
answered 409 with a sentence and changes nothing. The Run screen sends the name of the station its page works on,
keeps a link only for the station it was made on, and refuses to link to a runner that says it drives another, so a
Take over can only reach the arm of the station the person is on.

| Call | Does |
| --- | --- |
| `GET /status` | station, mode, cameras, policy, state, episode (with its corrections and failure events), sync progress, jump threshold |
| `GET /stream/<camera>.mjpg` | multipart MJPEG |
| `POST /run {model, planner, task}` | starts an episode; the policy drives |
| `POST /pause` | pauses, or resumes when paused |
| `POST /takeover` | pauses the policy, moves the leader arm to the follower, then gives the human control |
| `POST /handback` | closes the correction; the policy drives again |
| `POST /event {kind}` | marks a failure event (`drop`, `wrong_grasp` or `collision`) on the frame recorded last; it is saved with the episode and shows on the run's timeline in Review |
| `POST /end {outcome}` | saves the episode as `success`, `failure` or `aborted` |
| `POST /settings {jump_threshold_deg}` | sets the jump threshold |

States: `idle`, `running`, `paused`, `syncing`, `human`, `ended`. A call that does not fit the state is
answered 409 with a sentence.

The runner takes calls from the Run screen it is linked to and from nothing else. Take over pressed in the station
list of another browser of the company is stored by AfterShock, and the linked Run screen sends the `POST /takeover`
for it, once per press. The runner cannot tell the two apart and needs no change for it.

During a takeover `/status` carries `sync: {progress, joint_error_deg}`. The human gets control once the
largest joint error between leader and follower is 2 degrees or less. The jump of a correction is the
largest joint difference between the human's first command and the follower's state at that moment. A
correction whose jump is above the threshold is `flagged`. Corrections go into the episode manifest as
`corrections: [{start_frame, end_frame, jump_deg, flagged}]`. Joint values are in the units the robot
reports, which for an SO-101 through lerobot is degrees.

A policy may say which subtask it is on at each step (`subtask_index`, and `subtasks` when it has a list of
names of its own). The runner records that on every frame, and `/status` carries the last one as
`episode.subtask: {index, name}`, or null. The recorded "policy" of a replay says it when the dataset has a
`subtask_index` column and names for it in `meta/subtasks.parquet`. A lerobot checkpoint
(`--checkpoint`) does not: `select_action` returns an action only, so a run it drives carries no subtasks and
AfterShock cuts it by its own rules.

`planner` is a name that goes on the run; the runner runs no planner. What it has in a planner's place is a
scripted plan, for replays and tests: `--plan "Rules=/path/to/plan.json"` (repeatable) makes every run started
with the planner `Rules` follow that file, whatever its policy says.

```json
{"steps": [{"subtask": 0, "frames": 60}, {"subtask": 1, "frames": 45}, {"subtask": 2}]}
```

Each step holds its subtask for `frames` recorded frames, so a pause or the sync of a takeover does not move
the plan on. The last step may leave `frames` out and holds to the end of the run. The numbers count through the
subtasks of the station's task, or through a list of the plan's own when the file has `"subtasks": ["reach",
"grasp"]`. The frames are recorded and `/status` reads exactly as for a policy that says its subtask, and
AfterShock cuts the saved run where the plan changes subtask. The script reads no camera and decides nothing:
it shows that the boundaries travel from the runner to Review, not that a planner works. A plan file that
cannot be followed stops the runner at start with the reason.

`POST /event {kind}` marks a failure event on the frame recorded last, while a run is open and has a frame.
`/status` lists them as `episode.failure_events: [{kind, frame}]`, and they are saved with the episode. The
runner detects no failure by itself: the event is what the operator says. The Run screen has no button for
it yet, so today the call comes from your own script.

Episodes are recorded with aftershock-logger with `driver`, `intervention` and `policy_action`, and uploaded
through the ingest API when `AFTERSHOCK_URL` and `AFTERSHOCK_API_KEY` are set. The runner's logger does not
tell the server who drives while the run is recorded (`report_driver=False`): the Run screen that holds the
runner link reports the arm to the station list. After `/end`, `/status` carries
`upload: {state, reason?}` for the saved run: `waiting`, `uploaded`, `refused` with the server's reason, or `off`
when the runner has no server to upload to. The Run screen shows it.

AfterShock takes a run only when its cameras are cameras the station has. A public dataset names its cameras its
own way, so a replay can record them under the station's names: `--replay-camera up=top` (repeatable).

### Replay

`--replay` plays the episodes of a LeRobot dataset directory as if they were the robot. Camera frames and
joint states come from the dataset. The recorded action stands for the policy's action. The leader arm is
simulated: it rests 20 degrees away, travels to the follower at 30 degrees per second during a takeover, then commands the dataset's own human frames where
the dataset has an intervention column, and a scripted correction otherwise. A replay says so in three
places: `/status` has `mode: "replay"` and a `replay_label` that starts with "REPLAY", and each recorded run
carries a `source_ref` that starts with "REPLAY". A replay is not a hardware rollout.

## Tests

```
uv venv && uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
uv pip install -e ../logger-py -e ".[test]"
uv run pytest
```

`tests/job_api_double.py` is a test double for the training job API, written from the protocol contract.
`tests/fixtures/job_api_conversation.json` is one scripted exchange between a runner and the job API. The
double is tested against it here (`tests/test_conversation.py`) and the server is tested against the same
file in `apps/web/tests/api/train-queue.test.ts`, so the two cannot drift apart.

The tests marked `live` (`tests/test_live.py`) start the real app (`next start` on a Postgres database they
create, with the fs file store) and run `aftershock-runner train --once` against it as its own process. They
need `TEST_DATABASE_URL`, pnpm and Node, and are skipped without them. `tests/stub_lerobot_train.py` stands
in for `lerobot-train` there: nothing is trained in a test.

The drive server tests run over real HTTP against a `ReplayRobot` and the real Logger.
`examples/train_against_double.py` runs one real fine-tune through `aftershock-runner train --once` with
that double as the job API; `examples/load_checkpoint.py` loads the result and runs one inference.
