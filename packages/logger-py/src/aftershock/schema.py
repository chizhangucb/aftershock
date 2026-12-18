"""What log.frame and log.end accept. docs/schema.md is the prose form of this module."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

import numpy as np

from .errors import FrameError

DRIVERS = ("policy", "human")
OUTCOMES = ("success", "failure", "aborted")
FAILURE_EVENT_KINDS = ("drop", "wrong_grasp", "collision")
# What the server takes for one run, and what a timeline can show apart.
MAX_FAILURE_EVENTS = 50

STATE_KEYS = ("observation.state", "state")
IMAGE_PREFIX = "observation.images."
NESTED_IMAGE_KEYS = ("images", "observation.images")

DOC = "See docs/schema.md in aftershock-logger."


@dataclass(frozen=True)
class Camera:
    name: str
    height: int
    width: int

    @property
    def feature(self) -> str:
        return IMAGE_PREFIX + self.name


@dataclass(frozen=True)
class Layout:
    """The shape of an episode stream, fixed by the first frame."""

    state_dim: int
    action_dim: int
    cameras: tuple[Camera, ...]

    def describe(self) -> str:
        cams = ", ".join(f"{c.name} {c.height}x{c.width}" for c in self.cameras)
        return f"state[{self.state_dim}], action[{self.action_dim}], cameras: {cams}"

    def features(self) -> dict[str, dict]:
        """The LeRobot feature declaration for this layout."""
        out: dict[str, dict] = {
            "observation.state": {"dtype": "float32", "shape": (self.state_dim,), "names": None},
            "action": {"dtype": "float32", "shape": (self.action_dim,), "names": None},
            "policy_action": {"dtype": "float32", "shape": (self.action_dim,), "names": None},
            # Same declaration as lerobot-rollout --strategy.type=dagger.
            "intervention": {"dtype": "bool", "shape": (1,), "names": None},
            "next.success": {"dtype": "bool", "shape": (1,), "names": None},
        }
        for cam in self.cameras:
            out[cam.feature] = {
                "dtype": "video",
                "shape": (cam.height, cam.width, 3),
                "names": ["height", "width", "channels"],
            }
        return out


@dataclass(frozen=True)
class Frame:
    state: np.ndarray
    action: np.ndarray
    policy_action: np.ndarray | None
    driver: str
    subtask_index: int | None
    images: dict[str, np.ndarray]

    @property
    def layout(self) -> Layout:
        return Layout(
            state_dim=int(self.state.shape[0]),
            action_dim=int(self.action.shape[0]),
            cameras=tuple(Camera(n, int(a.shape[0]), int(a.shape[1])) for n, a in sorted(self.images.items())),
        )


def _vector(value: Any, what: str) -> np.ndarray:
    if hasattr(value, "detach"):
        value = value.detach().cpu().numpy()
    try:
        arr = np.asarray(value, dtype=np.float32)
    except (TypeError, ValueError):
        raise FrameError(f"{what} must be a flat list of numbers, got {type(value).__name__}. {DOC}") from None
    if arr.ndim != 1 or arr.size == 0:
        raise FrameError(f"{what} must be a flat list of numbers, got shape {tuple(arr.shape)}. {DOC}")
    if not np.all(np.isfinite(arr)):
        raise FrameError(f"{what} contains NaN or infinity.")
    return arr


def _image(value: Any, name: str) -> np.ndarray:
    if not isinstance(value, np.ndarray):
        raise FrameError(
            f'Camera "{name}" must be a numpy array of shape (height, width, 3) and dtype uint8, '
            f"got {type(value).__name__}. {DOC}"
        )
    if value.ndim != 3 or value.shape[2] != 3 or value.dtype != np.uint8:
        raise FrameError(
            f'Camera "{name}" must have shape (height, width, 3) and dtype uint8, '
            f"got shape {tuple(value.shape)} and dtype {value.dtype}. {DOC}"
        )
    if value.shape[0] % 2 or value.shape[1] % 2:
        raise FrameError(
            f'Camera "{name}" is {value.shape[0]}x{value.shape[1]}; H.264 needs an even height and width.'
        )
    return value


def _camera_name(name: Any) -> str:
    if not isinstance(name, str) or not name or any(ch in name for ch in "/\\. \t\n"):
        raise FrameError(
            f"Camera name {name!r} is not usable. Use letters, digits, - and _ only, for example \"top\" or \"wrist\"."
        )
    return name


def parse_frame(
    obs: Any,
    sent_action: Any,
    driver: Any = "policy",
    policy_action: Any = None,
    subtask_index: Any = None,
) -> Frame:
    if not isinstance(obs, Mapping):
        raise FrameError(f"obs must be a dict, got {type(obs).__name__}. {DOC}")

    state_keys = [k for k in STATE_KEYS if k in obs]
    if not state_keys:
        raise FrameError(f'obs has no joint state. Put it under "observation.state" (or "state"). {DOC}')
    if len(state_keys) > 1:
        raise FrameError('obs has both "observation.state" and "state". Send one of them.')

    images: dict[str, np.ndarray] = {}

    def add_image(name: Any, value: Any) -> None:
        name = _camera_name(name)
        if name in images:
            raise FrameError(f'Camera "{name}" appears twice in obs.')
        images[name] = _image(value, name)

    for key, value in obs.items():
        if key in STATE_KEYS:
            continue
        if key in NESTED_IMAGE_KEYS:
            if not isinstance(value, Mapping):
                raise FrameError(f'obs["{key}"] must be a dict of camera name to image. {DOC}')
            for name, image in value.items():
                add_image(name, image)
        elif isinstance(key, str) and key.startswith(IMAGE_PREFIX):
            add_image(key[len(IMAGE_PREFIX):], value)
        else:
            raise FrameError(
                f"obs has a key the logger does not know: {key!r}. Accepted keys: "
                f'"observation.state" (or "state"), "observation.images.<camera>", or an "images" dict. {DOC}'
            )
    if not images:
        raise FrameError(
            f'obs has no camera image. Put each one under "observation.images.<camera>" or in an "images" dict. {DOC}'
        )

    if driver not in DRIVERS:
        raise FrameError(f'driver must be "policy" or "human", got {driver!r}.')

    action = _vector(sent_action, "sent_action")
    policy = None if policy_action is None else _vector(policy_action, "policy_action")
    if policy is not None and policy.shape != action.shape:
        raise FrameError(
            f"policy_action has {policy.shape[0]} values but sent_action has {action.shape[0]}. They must match."
        )
    if subtask_index is not None:
        if isinstance(subtask_index, bool) or not isinstance(subtask_index, (int, np.integer)) or subtask_index < 0:
            raise FrameError(f"subtask_index must be a whole number, 0 or more, got {subtask_index!r}.")
        subtask_index = int(subtask_index)

    return Frame(
        state=_vector(obs[state_keys[0]], "The joint state"),
        action=action,
        policy_action=policy,
        driver=driver,
        subtask_index=subtask_index,
        images=images,
    )


def check_same_layout(expected: Layout, got: Layout) -> None:
    if expected != got:
        raise FrameError(
            "This frame does not match the first frame of the recording. "
            f"Expected {expected.describe()}. Got {got.describe()}."
        )


def check_task(task: Any) -> str:
    if not isinstance(task, str) or not task.strip():
        raise FrameError(
            'The task is empty. Pass task="Pick up the tube by the cap and lift it" to Logger(...), '
            "or leave it out to record the task the station has in use. Say what the robot should do in plain words."
        )
    return task.strip()


def check_outcome(outcome: Any) -> str:
    if outcome not in OUTCOMES:
        raise FrameError(f'outcome must be "success", "failure" or "aborted", got {outcome!r}.')
    return outcome


def check_corrections(corrections: Any, frames: int) -> list[dict] | None:
    if corrections is None:
        return None
    out = []
    for item in corrections:
        try:
            start, end = int(item["start_frame"]), int(item["end_frame"])
            jump, flagged = float(item["jump_deg"]), bool(item["flagged"])
        except (KeyError, TypeError, ValueError):
            raise FrameError(
                f"Each correction needs start_frame, end_frame, jump_deg and flagged, got {item!r}."
            ) from None
        if not 0 <= start < end <= frames:
            raise FrameError(f"A correction covers frames {start} to {end}, but the episode has {frames} frames.")
        out.append({"start_frame": start, "end_frame": end, "jump_deg": jump, "flagged": flagged})
    return out


def check_failure_event(kind: Any, frame: Any, frames: int) -> dict:
    """One failure event of an episode that has `frames` frames so far. No frame means the one logged last."""
    if kind not in FAILURE_EVENT_KINDS:
        raise FrameError(f'A failure event is "drop", "wrong_grasp" or "collision", got {kind!r}.')
    if frames == 0:
        raise FrameError("failure_event() was called before any frame() of the episode. Log the frame it happened on first.")
    if frame is None:
        frame = frames - 1
    if isinstance(frame, bool) or not isinstance(frame, (int, np.integer)) or not 0 <= frame < frames:
        raise FrameError(f"A failure event is on frame {frame!r}, but the episode has {frames} frames so far.")
    return {"kind": kind, "frame": int(frame)}


def check_subtasks(subtasks: Any) -> list[str] | None:
    """The names a subtask_index stands for, in index order. None stays None."""
    if subtasks is None:
        return None
    if isinstance(subtasks, str) or not isinstance(subtasks, (list, tuple)):
        raise FrameError(f'subtasks must be a list of names, for example ["reach", "grasp"], got {subtasks!r}.')
    for name in subtasks:
        if not isinstance(name, str) or not name.strip():
            raise FrameError(f"Every subtask needs a name in plain words, got {name!r}.")
    return [name.strip() for name in subtasks]


def run_length(values: list) -> list[list]:
    """["policy","policy","human"] -> [["policy", 0, 2], ["human", 2, 1]]. Also for a subtask index per frame: [0, 0, None] -> [[0, 0, 2], [None, 2, 1]]"""
    runs: list[list] = []
    for i, d in enumerate(values):
        if runs and runs[-1][0] == d:
            runs[-1][2] += 1
        else:
            runs.append([d, i, 1])
    return runs


def feature_declaration(feature: dict) -> dict:
    """What the server is told about one feature: its dtype and shape, and the element names when the dataset lists them flat."""
    out = {"dtype": feature["dtype"], "shape": list(feature["shape"])}
    names = feature.get("names")
    if isinstance(names, dict):
        # Older datasets nest the list under one key, as {"motors": [...]}.
        nested = list(names.values())
        names = nested[0] if len(nested) == 1 else None
    if isinstance(names, (list, tuple)) and names and all(isinstance(n, str) for n in names) and len(names) <= 64:
        out["names"] = [n[:100] for n in names]
    return out
