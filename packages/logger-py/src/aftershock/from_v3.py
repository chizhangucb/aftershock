"""Turn one episode of an existing LeRobotDataset v3 into an upload bundle. Used by import-hub and rollout-adapter."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from . import bundle as bundles
from .bundle import Bundle, FrameColumns
from .errors import DatasetError
from .schema import IMAGE_PREFIX, feature_declaration
from .v3 import EpisodeRef, V3Dataset


@dataclass(frozen=True)
class Mapping:
    """How columns that a dataset may lack are filled in."""

    station: str
    source: str            # "logger" | "import"
    driver_default: str    # used when the dataset has no intervention column
    outcome_default: str   # used when the dataset has no next.success column
    model: str | None = None
    planner: str | None = None


def _flat_bools(values: list) -> list[bool]:
    return [bool(v[0]) if isinstance(v, (list, tuple)) else bool(v) for v in values]


def subtask_indices(values: list) -> list[int | None]:
    """A dataset's subtask_index column as the logger keeps it. A frame without a subtask is None; datasets write it as -1 or null."""
    flat = [v[0] if isinstance(v, (list, tuple)) else v for v in values]
    return [None if v is None or int(v) < 0 else int(v) for v in flat]


def camera_size(feature: dict) -> tuple[int, int]:
    shape, names = list(feature["shape"]), feature.get("names")
    if names and "height" in names and "width" in names:
        return shape[names.index("height")], shape[names.index("width")]
    return shape[0], shape[1]


def bundle_episode(
    outbox: Path,
    dataset: V3Dataset,
    ref: EpisodeRef,
    *,
    episode_id: str,
    source_ref: str,
    mapping: Mapping,
) -> Bundle:
    existing = outbox / episode_id
    if (existing / "state.json").exists():
        return Bundle(existing)

    rows = dataset.rows(ref)
    for column in ("observation.state", "action"):
        if column not in rows.column_names:
            raise DatasetError(f'The dataset at {dataset.root} has no "{column}" column, which AfterShock needs.')
    if not dataset.video_keys:
        raise DatasetError(f"The dataset at {dataset.root} has no camera video, which AfterShock needs.")

    n = rows.num_rows
    intervention = dataset.intervention_column()
    if intervention and intervention in rows.column_names:
        driver = ["human" if v else "policy" for v in _flat_bools(rows[intervention].to_pylist())]
    else:
        driver = [mapping.driver_default] * n

    def optional(name):
        return rows[name].to_pylist() if name in rows.column_names else [None] * n

    stamps = np.asarray(rows["timestamp"].to_pylist(), dtype=np.float64)
    # A subtask number means something to AfterShock only through its name. A dataset that numbers its subtasks without
    # naming them is imported without them, not counted through a station task it was never recorded against.
    subtask_names = dataset.subtasks()
    subtask = subtask_indices(optional("subtask_index")) if subtask_names else [None] * n

    if "next.success" in rows.column_names:
        outcome = "success" if _flat_bools(rows["next.success"].to_pylist())[-1] else "failure"
    else:
        outcome = mapping.outcome_default

    tasks = dataset.tasks()
    task = tasks.get(rows["task_index"][0].as_py()) or (ref.tasks[0] if ref.tasks else "")
    if not str(task).strip():
        raise DatasetError(f"Episode {ref.index} of the dataset at {dataset.root} has no task text.")

    cameras = []
    for key in dataset.video_keys:
        height, width = camera_size(dataset.features[key])
        cameras.append({"name": key.removeprefix(IMAGE_PREFIX), "width": width, "height": height})
    features = {
        name: feature_declaration(f)
        for name, f in dataset.features.items()
        if name in rows.column_names or name in dataset.video_keys
    }
    start = {
        "id": episode_id,
        "station": mapping.station,
        "task": task,
        "fps": dataset.fps,
        "cameras": cameras,
        "features": features,
        "started_at": datetime.now(timezone.utc).isoformat(),
        "source": mapping.source,
        "source_ref": source_ref,
    }
    for key, value in (("robot_type", dataset.robot_type), ("model", mapping.model), ("planner", mapping.planner)):
        if value:
            start[key] = value

    frames = FrameColumns(
        timestamp=(stamps - stamps[0]).tolist(),
        state=rows["observation.state"].to_pylist(),
        action=rows["action"].to_pylist(),
        # The logger's own datasets mark "no policy action on this frame" with NaN.
        policy_action=[None if v is None or np.isnan(v).any() else v for v in optional("policy_action")],
        driver=driver,
        subtask_index=subtask,
    )
    with bundles.build_lock(outbox):
        made = bundles.begin(
            outbox, start=start, outcome=outcome, frames=frames, dataset_root=dataset.root.resolve(), episode_index=ref.index,
            subtask_names=subtask_names if any(index is not None for index in subtask) else None,
        )
        bundles.finish(made)
    return made
