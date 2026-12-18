"""A scripted subtask plan: a stand-in for a planner, for replays and tests. It reads no camera and decides nothing.

The plan file is JSON:

    {"subtasks": ["reach", "grasp", "lift"], "steps": [{"subtask": 0, "frames": 60}, {"subtask": 1, "frames": 45}, {"subtask": 2}]}

`steps` are in order. Each holds its subtask for `frames` recorded frames; the last one may leave `frames` out and
holds to the end of the run, as does the last step of a plan that is shorter than the run. `subtasks` names what
the indices count through. Left out, they count through the subtasks of the station's task.
"""

from __future__ import annotations

import json
from bisect import bisect_right
from dataclasses import dataclass
from pathlib import Path

from aftershock.errors import AftershockError


def _whole(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@dataclass(frozen=True)
class SubtaskPlan:
    subtasks: list[str] | None
    # The first frame of each step and the subtask it holds, in frame order. starts[0] is 0.
    starts: tuple[int, ...]
    indices: tuple[int, ...]

    def subtask_at(self, frame: int) -> int:
        """With steps of 60 and 45 frames: frames 0 to 59 are the first subtask, 60 to 104 the second, 105 on the third."""
        return self.indices[bisect_right(self.starts, frame) - 1]


def parse_plan(raw: object, where: str = "The plan") -> SubtaskPlan:
    if not isinstance(raw, dict) or not isinstance(raw.get("steps"), list) or not raw["steps"]:
        raise AftershockError(f'{where} must be a JSON object with a list "steps" of at least one step.')
    names = raw.get("subtasks")
    if names is not None and (not isinstance(names, list) or not names or not all(isinstance(n, str) and n.strip() for n in names)):
        raise AftershockError(f'{where}: "subtasks" must be a list of names, for example ["reach", "grasp"]. Leave it out to count through the station task\'s subtasks.')
    starts, indices, at = [], [], 0
    steps = raw["steps"]
    for number, step in enumerate(steps, start=1):
        index = step.get("subtask") if isinstance(step, dict) else None
        if not _whole(index) or index < 0:
            raise AftershockError(f'{where}: step {number} needs "subtask", a whole number, 0 or more.')
        if names is not None and index >= len(names):
            raise AftershockError(f'{where}: step {number} is on subtask {index}, but "subtasks" names {len(names)}.')
        frames = step.get("frames")
        if frames is None and number == len(steps):
            frames = 0
        elif not _whole(frames) or frames < 1:
            raise AftershockError(f'{where}: step {number} needs "frames", a whole number, 1 or more. Only the last step may leave it out.')
        starts.append(at)
        indices.append(index)
        at += frames
    return SubtaskPlan([n.strip() for n in names] if names is not None else None, tuple(starts), tuple(indices))


def load_plan(path: str | Path) -> SubtaskPlan:
    try:
        raw = json.loads(Path(path).read_text())
    except OSError as err:
        raise AftershockError(f"The plan file {path} cannot be read: {err.strerror or err}.") from None
    except ValueError:
        raise AftershockError(f"The plan file {path} is not JSON.") from None
    return parse_plan(raw, f"The plan file {path}")
