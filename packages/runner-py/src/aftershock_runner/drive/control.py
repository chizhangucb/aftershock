"""The control state machine of a rollout and the loop body that acts on it.

    idle --run--> running <--pause--> paused
    running | paused --takeover--> syncing --(leader reached the follower)--> human
    human | syncing --handback--> running
    running | paused | syncing | human --end--> ended --run--> running
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from enum import Enum
from typing import Protocol

import numpy as np
from aftershock.errors import AftershockError
from aftershock.schema import FAILURE_EVENT_KINDS

from .plan import SubtaskPlan
from .robot import Observation, Policy, Robot

OUTCOMES = ("success", "failure", "aborted")


class Mode(str, Enum):
    IDLE = "idle"
    RUNNING = "running"
    PAUSED = "paused"
    SYNCING = "syncing"
    HUMAN = "human"
    ENDED = "ended"


class Command(str, Enum):
    RUN = "run"
    PAUSE = "pause"
    TAKEOVER = "takeover"
    HANDBACK = "handback"
    END = "end"
    SYNCED = "synced"


TRANSITIONS: dict[tuple[Mode, Command], Mode] = {
    (Mode.IDLE, Command.RUN): Mode.RUNNING,
    (Mode.ENDED, Command.RUN): Mode.RUNNING,
    (Mode.RUNNING, Command.PAUSE): Mode.PAUSED,
    (Mode.PAUSED, Command.PAUSE): Mode.RUNNING,
    (Mode.RUNNING, Command.TAKEOVER): Mode.SYNCING,
    (Mode.PAUSED, Command.TAKEOVER): Mode.SYNCING,
    (Mode.SYNCING, Command.SYNCED): Mode.HUMAN,
    (Mode.SYNCING, Command.HANDBACK): Mode.RUNNING,
    (Mode.HUMAN, Command.HANDBACK): Mode.RUNNING,
    (Mode.RUNNING, Command.END): Mode.ENDED,
    (Mode.PAUSED, Command.END): Mode.ENDED,
    (Mode.SYNCING, Command.END): Mode.ENDED,
    (Mode.HUMAN, Command.END): Mode.ENDED,
}

REFUSALS = {
    Command.RUN: "A run is already going. End it first.",
    Command.PAUSE: "Pause and resume work only while the policy is driving or paused.",
    Command.TAKEOVER: "Take over works only while the policy is driving or paused.",
    Command.HANDBACK: "There is nothing to hand back: the human is not driving.",
    Command.END: "There is no run to end.",
}


class Refused(AftershockError):
    """The command does not fit the state. The message is shown to the operator."""


def next_mode(mode: Mode, command: Command) -> Mode:
    try:
        return TRANSITIONS[(mode, command)]
    except KeyError:
        raise Refused(REFUSALS.get(command, f"{command.value} is not possible while {mode.value}.")) from None


def jump_deg(first_command: np.ndarray, last_follower_state: np.ndarray) -> float:
    """The largest joint difference between the human's first command and where the follower was."""
    return float(np.max(np.abs(np.asarray(first_command, dtype=np.float64) - np.asarray(last_follower_state, dtype=np.float64))))


def sync_progress(error: float, start_error: float, tolerance: float) -> float:
    """0 at the error the sync began with, 1 once the error is within tolerance."""
    if error <= tolerance or start_error <= tolerance:
        return 1.0
    return float(min(1.0, max(0.0, (start_error - error) / (start_error - tolerance))))


@dataclass
class Correction:
    start_frame: int
    jump_deg: float
    flagged: bool
    end_frame: int | None = None

    def wire(self, frames: int) -> dict:
        return {
            "start_frame": self.start_frame,
            "end_frame": frames if self.end_frame is None else self.end_frame,
            "jump_deg": round(self.jump_deg, 3),
            "flagged": self.flagged,
        }


class Recorder(Protocol):
    def begin(self, task: str | None, model: str, planner: str | None, source_ref: str | None, subtasks: list[str] | None) -> str:
        """Start an episode. `subtasks` names what a frame's subtask index counts through, None for the station task's list. Returns the task it records under."""

    def frame(self, obs: Observation, action: np.ndarray, driver: str, policy_action: np.ndarray | None, subtask_index: int | None) -> None: ...

    def failure_event(self, kind: str, frame: int) -> None:
        """Mark a failure event of `kind` on a frame of the open episode."""

    def end(self, outcome: str, corrections: list[dict]) -> str:
        """Close the episode. Returns its id."""

    def upload(self, episode_id: str) -> dict:
        """{state: "waiting" | "uploaded" | "refused" | "off", reason?}: where the saved run is on its way to AfterShock."""
        ...


class Controller:
    """Owns the mode. Commands come from HTTP threads, tick() from the control loop; one lock orders them."""

    def __init__(
        self,
        robot: Robot,
        recorder: Recorder,
        *,
        policies: dict[str, Policy] | None = None,
        plans: dict[str, SubtaskPlan] | None = None,
        jump_threshold_deg: float = 10.0,
        sync_tolerance_deg: float = 2.0,
    ):
        self.robot, self.recorder = robot, recorder
        self.policies = dict(policies or {})
        # Scripted subtask plans by planner name. A run started with one of these names takes its subtasks from the plan.
        self.plans = dict(plans or {})
        self._plan: SubtaskPlan | None = None
        self.jump_threshold_deg = float(jump_threshold_deg)
        self.sync_tolerance_deg = sync_tolerance_deg
        self.mode = Mode.IDLE
        self.note: str | None = None
        self._lock = threading.RLock()
        self._policy: Policy | None = None
        self._task = ""
        self._frames = 0
        self._episode_id: str | None = None
        self._corrections: list[Correction] = []
        self._failure_events: list[dict] = []
        self._open: Correction | None = None
        self._awaiting_first_command = False
        self._sync: dict | None = None
        self._sync_start: float | None = None
        self._images: dict[str, np.ndarray] = {}
        self._subtask: int | None = None

    def run(self, model: str, planner: str | None, task: str | None) -> None:
        with self._lock:
            to = next_mode(self.mode, Command.RUN)
            policy = self.robot.policy(model) or self.policies.get(model)
            if policy is None:
                known = ", ".join(sorted(self.policies)) or "none"
                raise Refused(
                    f'No checkpoint is loaded for the model "{model}". Start the runner with --checkpoint "{model}=<directory>". Loaded: {known}.'
                )
            self.robot.begin_episode()
            self._plan = self.plans.get(planner) if planner else None
            self._policy = policy
            self._task = self.recorder.begin(task, model, planner, self.robot.source_ref, self._subtask_names())
            policy.reset()
            self._subtask = None
            self._frames, self._episode_id = 0, None
            self._corrections, self._open, self._sync, self.note = [], None, None, None
            self._failure_events = []
            self.mode = to

    def pause(self) -> None:
        with self._lock:
            self.mode = next_mode(self.mode, Command.PAUSE)

    def takeover(self) -> None:
        with self._lock:
            self.mode = next_mode(self.mode, Command.TAKEOVER)
            self._sync_start = None
            self._sync = {"progress": 0.0, "joint_error_deg": None}

    def handback(self) -> None:
        with self._lock:
            to = next_mode(self.mode, Command.HANDBACK)
            self._close_correction()
            self.robot.hold_leader()
            self._policy.reset()
            self._sync = None
            self.mode = to

    def failure_event(self, kind: str) -> None:
        """Mark a drop, a wrong grasp or a collision on the frame recorded last. The operator says it; the runner detects none."""
        with self._lock:
            if kind not in FAILURE_EVENT_KINDS:
                raise Refused('A failure event is "drop", "wrong_grasp" or "collision".')
            if self.mode in (Mode.IDLE, Mode.ENDED):
                raise Refused("There is no run to mark a failure event on.")
            if self._frames == 0:
                raise Refused("The run has no frames yet. A failure event goes on a recorded frame.")
            event = {"kind": kind, "frame": self._frames - 1}
            if event not in self._failure_events:
                self.recorder.failure_event(kind, event["frame"])
                self._failure_events.append(event)

    def end(self, outcome: str) -> str:
        with self._lock:
            if outcome not in OUTCOMES:
                raise Refused('outcome must be "success", "failure" or "aborted".')
            to = next_mode(self.mode, Command.END)
            if self._frames == 0:
                raise Refused("The run has no frames yet. Let it run for a moment before ending it.")
            self._close_correction()
            self.robot.hold_leader()
            self._episode_id = self.recorder.end(outcome, [c.wire(self._frames) for c in self._corrections])
            self._sync = None
            self.mode = to
            return self._episode_id

    def set_jump_threshold(self, degrees: float) -> None:
        with self._lock:
            if not isinstance(degrees, (int, float)) or isinstance(degrees, bool) or not degrees > 0:
                raise Refused("jump_threshold_deg must be a number above 0.")
            self.jump_threshold_deg = float(degrees)

    def _close_correction(self) -> None:
        if self._open is not None:
            self._open.end_frame = self._frames
            self._open = None
        self._awaiting_first_command = False

    def _subtask_names(self) -> list[str] | None:
        """What a frame's subtask index counts through: the list of the run's plan or of its policy, None for the station task's."""
        return self._plan.subtasks if self._plan else self._policy.subtasks

    def _subtask_now(self) -> int | None:
        """The subtask of the frame about to be recorded. A run with a plan follows the plan by its frame count, whatever the policy says."""
        return self._plan.subtask_at(self._frames) if self._plan else self._policy.subtask_index

    def _subtask_wire(self) -> dict | None:
        """The subtask of the last recorded frame: its index, and its name when the plan or the policy has a list of its own."""
        if self._subtask is None:
            return None
        names = self._subtask_names()
        return {"index": self._subtask, "name": names[self._subtask] if names and self._subtask < len(names) else None}

    def tick(self) -> None:
        """One control step."""
        with self._lock:
            obs = self.robot.observe()
            self._images = obs.images
            if self.mode is Mode.RUNNING:
                if self.robot.exhausted:
                    self.mode, self.note = Mode.PAUSED, "The recording has no more frames. End the run."
                    return
                action = self._policy.act(obs, self._task)
                self._subtask = self._subtask_now()
                sent = self.robot.send_action(action)
                self.recorder.frame(obs, sent, "policy", action, self._subtask)
                self._frames += 1
            elif self.mode is Mode.SYNCING:
                error = self.robot.sync_leader(obs.state)
                if self._sync_start is None:
                    self._sync_start = error
                self._sync = {
                    "progress": round(sync_progress(error, self._sync_start, self.sync_tolerance_deg), 3),
                    "joint_error_deg": round(error, 2),
                }
                if error <= self.sync_tolerance_deg:
                    self.robot.release_leader()
                    self._awaiting_first_command = True
                    self.mode = next_mode(self.mode, Command.SYNCED)
            elif self.mode is Mode.HUMAN:
                if self.robot.exhausted:
                    self._close_correction()
                    self.mode, self.note = Mode.PAUSED, "The recording has no more frames. End the run."
                    return
                command = self.robot.leader_action()
                if self._awaiting_first_command:
                    jump = jump_deg(command, obs.state)
                    self._open = Correction(self._frames, jump, jump > self.jump_threshold_deg)
                    self._corrections.append(self._open)
                    self._awaiting_first_command = False
                wanted = self._policy.act(obs, self._task)
                self._subtask = self._subtask_now()
                sent = self.robot.send_action(command)
                self.recorder.frame(obs, sent, "human", wanted, self._subtask)
                self._frames += 1

    def image(self, camera: str) -> np.ndarray | None:
        with self._lock:
            return self._images.get(camera)

    def status(self) -> dict:
        with self._lock:
            robot = self.robot
            body: dict = {
                "mode": robot.mode,
                "robot_type": robot.robot_type,
                "cameras": list(robot.cameras),
                "fps": robot.fps,
                "policy": {"name": self._policy.name if self._policy else None, "loaded": bool(self._policy and self._policy.loaded)},
                "state": self.mode.value,
                "jump_threshold_deg": self.jump_threshold_deg,
            }
            if robot.replay_label:
                body["replay_label"] = robot.replay_label
            if self.mode is not Mode.IDLE:
                body["episode"] = {
                    "id": self._episode_id,
                    "t_frames": self._frames,
                    "driver": "human" if self.mode is Mode.HUMAN else "policy",
                    "task": self._task,
                    "source_ref": robot.source_ref,
                    "corrections": [c.wire(self._frames) for c in self._corrections],
                    "failure_events": [dict(event) for event in self._failure_events],
                    "subtask": self._subtask_wire(),
                }
            if self.mode is Mode.ENDED and self._episode_id:
                body["upload"] = self.recorder.upload(self._episode_id)
            if self._sync is not None and self.mode in (Mode.SYNCING, Mode.HUMAN):
                body["sync"] = dict(self._sync)
            if self.note:
                body["note"] = self.note
            return body
