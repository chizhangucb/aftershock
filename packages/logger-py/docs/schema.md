# What `log.frame` and `log.end` accept

This is the full list. A call with anything else raises `aftershock.FrameError` with a sentence that says
what was wrong. Nothing is guessed or silently dropped.

## `Logger(station, *, task, fps, root, api_key, base_url, upload, robot_type, model, planner, subtasks, report_driver)`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `station` | str | yes | Name of the station in AfterShock, for example `"so101-01"`. |
| `task` | str | no, default the task the station has in use | What the robot should do, in plain words. Without a server to ask, it is required. Empty raises. Can be changed between episodes with `log.task = "..."`. |
| `fps` | int, frames per second | no, default 30 | The rate your loop runs at. Written to the dataset as its nominal rate. |
| `root` | path | no, default `~/.aftershock/stations/<station>` | Where the dataset and the outbox live. |
| `api_key` | str | no, default `AFTERSHOCK_API_KEY` | Without a key and a URL the logger records locally and does not upload. |
| `base_url` | str | no, default `AFTERSHOCK_URL` | Address of the AfterShock server. |
| `upload` | bool | no, default `True` | `False` never starts the uploader. |
| `robot_type` | str | no | Written to the dataset, for example `"so101_follower"`. |
| `model`, `planner` | str | no | Names shown in AfterShock. They decide which pack the runs land in. |
| `report_driver` | bool | no, default `True` | `False` keeps the Logger from telling the server who drives while an episode is recorded. The episode then reaches the server only when it is uploaded. |
| `subtasks` | list of str | no | The names `subtask_index` counts through, when your loop's subtask list is its own and not the station task's. Can be changed between episodes with `log.subtasks = [...]`. |

## `log.frame(obs, sent_action, driver="policy", policy_action=None, *, subtask_index=None)`

Call it once per control step. The first call of a recording fixes the layout: the number of joints, the
length of the action, and the name and size of every camera. Every later call must match it.

### `obs` (dict, required)

| Key | Type and shape | Units | Required | Meaning |
| --- | --- | --- | --- | --- |
| `"observation.state"` or `"state"` | N numbers: list, tuple, numpy array or torch tensor, any real dtype, shape `(N,)`. Stored as float32. | Whatever your robot's driver reports, unchanged (for a LeRobot SO-101 follower, the six `.pos` values). Use the same units as `sent_action`. | yes, exactly one of the two keys | Joint state measured at this step. |
| `"observation.images.<camera>"` | numpy array, dtype `uint8`, shape `(height, width, 3)` | RGB, 0 to 255 | at least one camera | One frame from the camera named `<camera>`. Height and width must be even. |
| `"images"` or `"observation.images"` | dict of `<camera>` to an array as above | RGB, 0 to 255 | alternative to the row above | The same thing, nested. Both forms can be mixed as long as no camera appears twice. |

Camera names use letters, digits, `-` and `_`, for example `top`, `side`, `wrist`. They should be the
names the station shows; the server refuses an episode whose cameras the station does not know.

Any other key in `obs` is refused. NaN or infinity in the state is refused.

### The other arguments

| Argument | Type and shape | Units | Required | Meaning |
| --- | --- | --- | --- | --- |
| `sent_action` | M numbers, shape `(M,)`, stored as float32 | Same as your robot's command, normally the units of the state | yes | The action that was actually sent to the robot at this step, whoever chose it. |
| `driver` | `"policy"` or `"human"` | | no, default `"policy"` | Who chose `sent_action`. `"human"` frames get `intervention = true`. |
| `policy_action` | M numbers, shape `(M,)`, same length as `sent_action` | Same as `sent_action` | no | What the policy asked for at this step. Pass it on human frames too if the policy kept running; the difference to `sent_action` is what Review charts. Leave it out when no policy ran. |
| `subtask_index` | int, 0 or more | index into `subtasks` when the Logger was given them, otherwise into the subtasks of the station's task | no | Which subtask this frame belongs to, if your software knows. When any frame of an episode has one, the stretches of equal index become the run's subtask segments in Review, as proposals; a stretch without an index, or with an index no name belongs to, is an unnamed segment. An episode without any is cut by AfterShock's rules. |

The time of each frame is taken by the logger from a monotonic clock when `frame` is called. You do not
pass timestamps.

## `log.failure_event(kind, *, frame=None)`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `kind` | `"drop"`, `"wrong_grasp"` or `"collision"` | yes | What went wrong. |
| `frame` | int, 0 or more, below the number of frames logged so far | no, default the frame logged last | The frame of this episode the event is on, for a detector that notices late. |

Call it after the `log.frame` the event happened on. It raises before the first frame of an episode, for another kind and
for a frame that was not logged. The same kind on the same frame twice is one event. The 51st event of an episode raises:
mark the frame a failure starts on, not every frame it lasts. An event does not change the outcome; say that with `log.end`.

## `log.end(outcome)`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `outcome` | `"success"`, `"failure"` or `"aborted"` | yes | How the episode ended. `"aborted"` means it was cut short and should not count for or against the policy. |

`end` raises if no frame was logged since the last `end`. It returns the episode id (a UUID string).

## What is written

### In the local LeRobotDataset v3

| Feature | dtype, shape | From |
| --- | --- | --- |
| `observation.state` | float32, `(N,)` | `obs` |
| `action` | float32, `(M,)` | `sent_action` |
| `policy_action` | float32, `(M,)` | `policy_action`; NaN on frames where it was not passed |
| `intervention` | bool, `(1,)` | `driver == "human"`. The same declaration `lerobot-rollout --strategy.type=dagger` uses. |
| `next.success` | bool, `(1,)` | true on the last frame of an episode ended with `"success"`, false elsewhere |
| `observation.images.<camera>` | video, `(height, width, 3)`, H.264 yuv420p | `obs` |
| `timestamp`, `frame_index`, `episode_index`, `index`, `task_index` | added by LeRobot | `timestamp` is `frame_index / fps` |

The outcome of each episode is also in `meta/aftershock_episodes.jsonl`, one JSON object per line:
`episode_index`, `episode_id`, `outcome`, `task`, `station`, `started_at` (UTC, ISO 8601), `frames`, and
`failure_events` (`[{kind, frame}]`) when the episode has any.

### In the upload (`frames.parquet`, one row per `log.frame` call)

| Column | Type | Meaning |
| --- | --- | --- |
| `frame_index` | int64 | 0, 1, 2, ... |
| `timestamp` | float64, seconds | Measured time since the first frame of the episode. |
| `observation.state` | float32[N] | |
| `action` | float32[M] | The action sent to the robot. |
| `policy_action` | float32[M], nullable | Null where it was not passed. |
| `intervention` | bool | True when `driver` is `"human"`. |
| `driver` | string | `"policy"` or `"human"`. |
| `subtask_index` | int64, nullable | |

Each camera is uploaded as `videos/<camera>.mp4`, H.264, one file per episode.

### In the end manifest: `quality_stats`

The server never opens the parquet, so the logger says how the joints moved when it ends an episode. Imports send it too.

| Key | Type | Meaning |
| --- | --- | --- |
| `movement_sum` | number, 0 or more | The sum over frames and joints of `abs(state[t] - state[t-1])`, in the units of `observation.state`. |
| `jerk_rms` | number, 0 or more | The root mean square, over frames and joints, of the third finite difference of `observation.state` times `fps` cubed: jerk in joint units per second cubed. 0 for an episode of three frames or fewer. |

Review uses them to list episodes worth a second look: one that moved less than a quarter of its pack's median `movement_sum`
is flagged "low movement", and one whose `jerk_rms` is above the pack's upper quartile by more than 1.5 interquartile ranges is
flagged "jerky". An episode without `quality_stats` is judged on its length alone.

### In the end manifest: `failure_events`

Sent only when `log.failure_event` was called in the episode: `[{kind, frame}]` in frame order. The server refuses an
event on a frame the episode does not have.

### While the episode is recorded: who drives

With a server and a key, the Logger sends the episode's start (`POST /api/v1/episodes`, the same request the upload sends
later, so it is one episode) when the first frame is logged, then `POST /api/v1/episodes/{id}/driver` with
`{"driver": "policy" | "human"}` on every change of `driver` and every 5 seconds while frames are logged. A loop that stops calling `log.frame` stops
being reported, and the station list then reads "run in progress" until `log.end`. A thread of its own sends them. A
report that fails is logged once as a warning and tried again with the next one; an episode the server refuses to open is
recorded and refused again, with the same sentence, when it is uploaded.

### In the end manifest: `subtasks` and `subtask_names`

Sent only when a frame of the episode has a `subtask_index`.

| Key | Type | Meaning |
| --- | --- | --- |
| `subtasks` | list of `[index, start_frame, length]`, index an int or null | The `subtask_index` column as stretches of equal value, covering every frame. The server refuses stretches that leave frames out. |
| `subtask_names` | list of str | The `subtasks` the Logger was given, when it was given any. An import sends the names the dataset lists in `meta/subtasks.parquet`, and leaves a dataset's subtask numbers out when it lists no names for them. |

## Optional: where the episode came from, and corrections

`Logger(..., source_ref="...")` puts a free text on the run that says where it came from. A replayed
recording must say so there.

`log.end(outcome, corrections=[...])` adds takeovers to the upload manifest, one entry per human stretch:
`{start_frame, end_frame, jump_deg, flagged}`. `jump_deg` is the largest joint difference between the
human's first command and the follower's state at that moment; `flagged` is true when it was above the
threshold in use. `aftershock-runner drive` fills this in. Leave it out when you do not measure it.

## What the Check looks at

After each upload the server checks the episode and the Station screen shows the result. An episode is
refused when it has no camera, no joint state, no driver, no outcome, or a file that did not arrive
intact. It is accepted with a warning when the measured frame rate moved by more than 10 percent of `fps`
or when `policy_action` is missing. The logger reports the frame rate as the mean over the episode and
the lowest and highest rate over any window of one second.
