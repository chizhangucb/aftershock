# aftershock-logger

Record what your robot's control loop does and send it to AfterShock. Each episode is written to a
[LeRobotDataset v3](https://huggingface.co/docs/lerobot/en/lerobot-dataset-v3) on your disk first, then
uploaded in the background. Nothing in your loop waits for the network.

## Quick start

From nothing to a run on the Review screen. Every command below was run as written on 2026-11-13, against a local server.

```
cd packages/logger-py && uv build                     # writes dist/aftershock_logger-0.1.0-py3-none-any.whl
uv venv --python 3.12 && . .venv/bin/activate
uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
uv pip install dist/aftershock_logger-0.1.0-py3-none-any.whl
export AFTERSHOCK_URL=http://localhost:3000           # your AfterShock server
export AFTERSHOCK_API_KEY=aftr_...                    # My account, "New API key"; it is shown once
aftershock check --station so101-01                   # prints the station's Check line, which proves the key and the address
```

Then add the three calls of the next section to your control loop. The station name is the one in the AfterShock menu;
a second station is another `Logger(station="so101-02")`. Each `log.end()` files one run, which appears on Review
within two seconds when the page is in Watch mode.

## Install

`lerobot` depends on PyTorch. On a machine without an NVIDIA GPU, install the CPU build first so pip does
not pull the CUDA one:

```
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
pip install aftershock-logger
```

Python 3.12 or newer. The package is not on PyPI yet; until it is, install the wheel you were given
(`pip install aftershock_logger-0.1.0-py3-none-any.whl`).

## Add it to your control loop

```python
from aftershock import Logger
log = Logger(station="so101-01")

# once per control step
log.frame(obs, sent_action,
          driver="policy",  # or "human"
          policy_action=a_policy)
log.end(outcome="success")
```

Two settings come from the environment, or from keyword arguments of the same meaning:

| Variable | Argument | What it is |
| --- | --- | --- |
| `AFTERSHOCK_URL` | `base_url=` | Address of your AfterShock server. Without it the logger records locally only. |
| `AFTERSHOCK_API_KEY` | `api_key=` | A key from My account. Without it the logger records locally only. |

One more is read from the environment only, by the logger and the `aftershock` command: `VERCEL_AUTOMATION_BYPASS_SECRET`.
Set it when the server is a Vercel deployment behind Deployment Protection (a preview, for example). Its value is then sent
as the `x-vercel-protection-bypass` header on every request to the server, and never to the file storage that signed
upload and download URLs point at. Without it nothing changes.

The task is the one the station has in use on the Station screen. The logger asks the server for it when it starts and
keeps the answer for a start without network. Pass `task="..."` to record another task; without a server, `task=` is required.

`obs` is a dict with the joint state and one image per camera. Every accepted field, with units and
dtypes, is in [docs/schema.md](docs/schema.md).

While an episode is recorded, the station list in AfterShock (the menu at the top left) says who drives it: "policy
running" or "human driving". The logger tells the server from a thread of its own when the first frame is logged, when
`driver` changes and every 5 seconds while frames are logged, so `log.frame` never waits for the network; when the server cannot be reached the
list says nothing and the episode is recorded all the same.

`log.failure_event("drop")` marks a failure event on the frame just logged: `"drop"`, `"wrong_grasp"` or `"collision"`.
The events show on the run's timeline in Review, where a person can move or delete them and place more. An episode holds
at most 50.

`log.end(outcome)` takes `"success"`, `"failure"` or `"aborted"`. The next `log.frame(...)` starts a new
episode. `log.close()` (or `with Logger(...) as log:`) saves an unfinished episode as `"aborted"` and gives
the uploader up to 30 seconds to finish.

## What ends up on disk

`root` defaults to `~/.aftershock/stations/<station>` (`AFTERSHOCK_HOME` moves `~/.aftershock`).

```
<root>/                              a LeRobotDataset v3, repo_id "aftershock/<station>"
  data/ meta/ videos/                H.264 video, finalized after every episode
  meta/aftershock_episodes.jsonl     one line per episode: id, outcome, task, start time, failure events
  outbox/<episode id>/               the upload bundle and its state
```

The dataset loads with LeRobot at any time:

```python
from lerobot.datasets.lerobot_dataset import LeRobotDataset
ds = LeRobotDataset("aftershock/so101-01", root="~/.aftershock/stations/so101-01")
```

Besides `observation.state`, `action` and the camera videos it has `intervention` (bool, true on frames a
human drove, the same column `lerobot-rollout --strategy.type=dagger` writes), `policy_action` (what the
policy asked for; NaN on frames where you did not pass one) and `next.success` (true on the last frame of
an episode that ended with `"success"`).

## Uploading

Each finished episode becomes a bundle: `frames.parquet`, one mp4 per camera and a manifest. A background
thread sends it. If the machine is offline, the server is down or the process dies, the bundle stays in
the outbox and goes out the next time a `Logger` starts on that root, or when you run:

```
aftershock upload --root ~/.aftershock/stations/so101-01
aftershock status --root ~/.aftershock/stations/so101-01
```

A file the server already has is not sent twice. An episode the server refuses (for example a camera name
the station does not know) is kept with the server's reasons; `aftershock status` prints them and
`aftershock upload --retry-refused` tries again after you fix the cause.

## Commands

| Command | What it does |
| --- | --- |
| `aftershock status [--root DIR \| --station NAME]` | Episodes in the outbox by state, with refusal reasons and the last error. |
| `aftershock upload [--root DIR \| --station NAME] [--retry-refused] [--timeout S]` | Send what is waiting. Exit code 0 when nothing is left. |
| `aftershock check --station NAME` | Print the station's Check line for the last episode the server received. |
| `aftershock import-hub REPO_ID --station NAME [--episodes 0,3-5] [--driver human\|policy] [--outcome ...]` | Bring a LeRobot v3 dataset from the Hugging Face Hub into AfterShock, one run per episode. |
| `aftershock export --pack ID --station NAME --out DIR [--drop-intervention]` | Write a pack as a LeRobotDataset v3 and print the training commands. |
| `aftershock rollout-adapter --dataset DIR --station NAME` | Feed episodes recorded by `lerobot-rollout` to Watch mode without changing your code. |

`import-hub` downloads anonymously. A `intervention`, `is_intervention`,
`complementary_info.is_intervention` or `observation.intervention` column becomes the driver of each frame.
A dataset without one is taken as human-driven demos unless you pass `--driver policy`. The outcome comes
from `next.success` when the dataset has it, otherwise from `--outcome` (default `success`). Video that is
not H.264 is re-encoded so it plays in a browser. A v2.1 dataset is not imported; the command prints the
official converter step instead.

An imported episode is known by its station, dataset, Hub revision and episode number. Importing it again, also
from another machine or after its upload bundles were deleted, makes no second run: the command prints
`already imported <dataset>@<revision>#<episode>: run <n> of pack <id>, nothing was sent again`. A new revision of
the dataset is imported as new runs. Each run keeps the task text of its dataset. When that task is not one the
station lists, AfterShock does not guess subtasks for it: Review shows one unlabeled segment until you name it.

`rollout-adapter` watches the directory `lerobot-rollout` records into (for example with
`--strategy.type=dagger`) and uploads each episode with its `intervention` column as the driver. LeRobot
writes the episode index when it closes its files, so the episodes of a session arrive when the session
ends, not one by one while it runs. The adapter has been run against datasets written by LeRobot's
dataset writer, not next to a live `lerobot-rollout` on a robot.

`export` writes one line per episode into `meta/aftershock_episodes.jsonl`: the run it came from, its outcome, its
failure marker and its `failure_events` (`[{kind, frame}]`, as Review left them, whether the logger sent them or a person
placed them; `frame` counts from the start of the exported episode).

`export` needs `--drop-intervention` when you plan to merge the result with demos that have no
`intervention` column, because LeRobot only merges datasets with identical features.

## Tests

```
uv venv && uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
uv pip install -e ".[test]"
uv run pytest                      # tests marked hub download three small public datasets anonymously
uv run pytest -m "not hub and not wheel"
```

`tests/contract_double.py` is a test double for the AfterShock ingest server, written from the protocol
contract. The upload tests run against it, not against a real server.
