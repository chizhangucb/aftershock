"""What the control loop needs from a robot, and the replay stand-in that needs no hardware."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Protocol

import numpy as np
from aftershock.errors import AftershockError
from aftershock.from_v3 import subtask_indices
from aftershock.schema import IMAGE_PREFIX
from aftershock.v3 import V3Dataset
from aftershock.video import decode


@dataclass(frozen=True)
class Observation:
    state: np.ndarray
    images: dict[str, np.ndarray]


class Policy(Protocol):
    name: str
    loaded: bool
    # The subtask the policy was on at the step it last acted for, None when it does not say. An index into `subtasks`
    # when the policy has a list of its own, and otherwise into the subtasks of the station's task.
    subtask_index: int | None
    subtasks: list[str] | None

    def reset(self) -> None: ...

    def act(self, obs: Observation, task: str) -> np.ndarray: ...


class Robot(Protocol):
    mode: str  # "robot" | "replay"
    replay_label: str | None
    robot_type: str
    cameras: list[str]
    fps: int

    @property
    def exhausted(self) -> bool:
        """True when no further step is possible (a recording that has run out). Hardware never is."""

    @property
    def source_ref(self) -> str | None:
        """Goes on the recorded run. A replay names itself here."""

    def connect(self) -> None: ...

    def close(self) -> None: ...

    def begin_episode(self) -> None: ...

    def observe(self) -> Observation: ...

    def send_action(self, action: np.ndarray) -> np.ndarray:
        """Returns the action that was really sent."""

    def leader_action(self) -> np.ndarray:
        """What the human commands through the leader arm right now."""

    def sync_leader(self, target: np.ndarray) -> float:
        """Move the leader one control step toward `target`. Returns the largest joint error left, in degrees."""

    def release_leader(self) -> None:
        """Let the human move the leader."""

    def hold_leader(self) -> None:
        """Keep the leader where it is once the human has handed back."""

    def policy(self, model: str) -> Policy | None:
        """A policy that only this robot can provide (the recorded actions of a replay), or None."""


def step_toward(current: np.ndarray, target: np.ndarray, max_step: float) -> np.ndarray:
    """[0, 10] toward [5, 0] with max_step 2 -> [2, 8]"""
    return current + np.clip(target - current, -max_step, max_step)


class RecordedPolicy:
    """The "policy" of a replay: the action the dataset recorded at the current frame."""

    loaded = True

    def __init__(self, name: str, robot: "ReplayRobot"):
        self.name, self._robot = name, robot
        self.subtask_index: int | None = None
        self.subtasks = robot.subtasks

    def reset(self) -> None:
        self.subtask_index = None

    def act(self, obs: Observation, task: str) -> np.ndarray:
        self.subtask_index = self._robot.recorded_subtask()
        return self._robot.recorded_action()


class ReplayRobot:
    """Plays the episodes of a LeRobot dataset directory as if they were the robot. Not hardware.

    Camera frames and joint states come from the dataset. The recorded action stands for the policy's
    action. The leader arm is simulated: it rests `leader_rest_deg` away from where the episode starts, travels
    to the follower at `sync_speed_deg_s` during a takeover, then commands the dataset's own human frames where it has an intervention column, and otherwise a
    scripted correction that eases from the follower's pose to the recorded action plus a bump of
    `bump_deg` on the first joint. `leader_offset_deg` shifts that scripted command on every joint from
    its first frame, which is how a jump can be produced on purpose.
    A dataset with a `subtask_index` column and the names for it says which subtask each frame belongs to, and its
    recorded "policy" reports that; a dataset without the column, or without the names, reports none.
    """

    mode = "replay"

    def __init__(
        self,
        dataset_dir: str | Path,
        *,
        sync_speed_deg_s: float = 30.0,
        leader_rest_deg: float = 20.0,
        bump_deg: float = 5.0,
        leader_offset_deg: float = 0.0,
        camera_names: dict[str, str] | None = None,
    ):
        self.root = Path(dataset_dir)
        self._dataset = V3Dataset.open(self.root)
        self._refs = self._dataset.episodes()
        self.fps = int(round(self._dataset.fps))
        self.robot_type = self._dataset.robot_type or "unknown"
        recorded = [key.removeprefix(IMAGE_PREFIX) for key in self._dataset.video_keys]
        # AfterShock takes a run only with cameras the station has, and a public dataset names its cameras its own way.
        self._camera_names = dict(camera_names or {})
        for name in self._camera_names:
            if name not in recorded:
                raise AftershockError(f'The recording has no camera named "{name}". It has: {", ".join(recorded)}.')
        self.cameras = [self._camera_names.get(name, name) for name in recorded]
        self.replay_label = f"REPLAY of the recorded dataset {self.root.name}. This is not a robot."
        self._sync_step = sync_speed_deg_s / self.fps
        self._rest_deg = leader_rest_deg
        self._bump_deg, self._offset_deg = bump_deg, leader_offset_deg
        self._intervention = self._dataset.intervention_column()
        self.subtasks = self._dataset.subtasks()
        self._next_episode = 0
        self._episode = 0
        self._load(0)

    def _load(self, episode: int) -> None:
        ref = self._refs[episode]
        rows = self._dataset.rows(ref)
        self._episode = episode
        self._state = np.asarray(rows["observation.state"].to_pylist(), dtype=np.float32)
        self._action = np.asarray(rows["action"].to_pylist(), dtype=np.float32)
        if self._intervention and self._intervention in rows.column_names:
            flat = [bool(v[0]) if isinstance(v, list) else bool(v) for v in rows[self._intervention].to_pylist()]
            self._human = np.asarray(flat, dtype=bool)
        else:
            self._human = np.zeros(ref.length, dtype=bool)
        # Without the dataset's names a subtask number would be read as a place in the station's task, which this recording never knew.
        named = self.subtasks and "subtask_index" in rows.column_names
        self._subtask = subtask_indices(rows["subtask_index"].to_pylist()) if named else [None] * ref.length
        self._streams: dict[str, Iterator[np.ndarray]] = {
            self._camera_names.get(name, name): decode(v.path, v.from_ts, v.to_ts, self._dataset.fps)
            for v in ref.videos
            for name in [v.key.removeprefix(IMAGE_PREFIX)]
        }
        self._cursor = 0
        self._done = False
        self._images = {name: next(stream) for name, stream in self._streams.items()}
        self._leader = self._state[0] + self._rest_deg
        self._released_at: int | None = None
        self._takeover_state = self._state[0].copy()

    @property
    def exhausted(self) -> bool:
        return self._done

    @property
    def source_ref(self) -> str:
        return f"REPLAY {self.root.name}#{self._refs[self._episode].index} (recorded episode played back, not a hardware rollout)"

    def connect(self) -> None:
        pass

    def close(self) -> None:
        self._streams = {}

    def begin_episode(self) -> None:
        self._load(self._next_episode)
        self._next_episode = (self._next_episode + 1) % len(self._refs)

    def observe(self) -> Observation:
        return Observation(self._state[self._cursor].copy(), dict(self._images))

    def recorded_action(self) -> np.ndarray:
        return self._action[self._cursor].copy()

    def recorded_subtask(self) -> int | None:
        return self._subtask[self._cursor]

    def send_action(self, action: np.ndarray) -> np.ndarray:
        if self._cursor + 1 >= len(self._state):
            self._done = True
        else:
            self._cursor += 1
            self._images = {name: next(stream) for name, stream in self._streams.items()}
        return np.asarray(action, dtype=np.float32)

    def leader_action(self) -> np.ndarray:
        i = self._cursor
        if self._human[i]:
            command = self._action[i].copy()
        else:
            since = i - (self._released_at if self._released_at is not None else i)
            ease = min(1.0, (since + 1) / max(1, self.fps // 2))
            target = self._action[i].copy()
            target[0] += self._bump_deg * min(1.0, since / self.fps)
            command = self._takeover_state * (1 - ease) + target * ease + self._offset_deg
        self._leader = command
        return command.astype(np.float32)

    def sync_leader(self, target: np.ndarray) -> float:
        self._leader = step_toward(self._leader, target, self._sync_step)
        return float(np.max(np.abs(self._leader - target)))

    def release_leader(self) -> None:
        self._released_at = self._cursor
        self._takeover_state = self._state[self._cursor].copy()

    def hold_leader(self) -> None:
        self._released_at = None

    def policy(self, model: str) -> Policy:
        return RecordedPolicy(model, self)
