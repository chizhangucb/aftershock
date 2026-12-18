"""One episode on disk, ready for the ingest protocol.

    outbox/<episode id>/
        episode.json     written once: the POST /episodes body, the outcome, where the video comes from
        frames.parquet   written once: one row per frame, the columns of the ingest contract
        videos/<camera>.mp4
        manifest.json    written once, after the videos
        state.json       the only file that changes: where the upload stands

Every step that moves the state forward can run again after a crash and lands in the same place.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import time
from contextlib import contextmanager
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .errors import BundleError, DatasetError
from .schema import IMAGE_PREFIX, run_length
from .v3 import V3Dataset
from .video import extract

try:
    import fcntl
except ImportError:  # Windows has no flock; the steps stay idempotent, only the mutual exclusion is lost.
    fcntl = None

FRAMES_FILE = "frames.parquet"


@contextmanager
def file_lock(path: Path, *, blocking: bool):
    """Yields True when the lock is held, False when another process holds it (non-blocking only)."""
    if fcntl is None:
        yield True
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except OSError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def build_lock(outbox: Path, *, blocking: bool = True):
    """Held from begin() to finish(), so nobody mistakes a bundle that is being built for one left by a crash."""
    return file_lock(outbox / ".build.lock", blocking=blocking)


class State(str, Enum):
    BUILDING = "building"    # frames.parquet is written, the videos are not cut yet
    PENDING = "pending"      # complete on disk, the server has not heard of it
    STARTED = "started"      # POST /episodes accepted
    UPLOADING = "uploading"  # signed URLs were issued at least once
    ENDED = "ended"          # POST /end accepted, payload files deleted
    REFUSED = "refused"      # the server said no; reasons are in state.json

    @property
    def terminal(self) -> bool:
        return self in (State.ENDED, State.REFUSED)


@dataclass
class FrameColumns:
    timestamp: list[float]
    state: list[np.ndarray]
    action: list[np.ndarray]
    policy_action: list[np.ndarray | None]
    driver: list[str]
    subtask_index: list[int | None]

    def table(self) -> pa.Table:
        n = len(self.timestamp)
        state_dim = len(self.state[0])
        action_dim = len(self.action[0])

        def vectors(values, dim):
            return pa.array(
                [None if v is None else np.asarray(v, dtype=np.float32).tolist() for v in values],
                type=pa.list_(pa.float32(), dim),
            )

        return pa.table(
            {
                "frame_index": pa.array(range(n), type=pa.int64()),
                "timestamp": pa.array(self.timestamp, type=pa.float64()),
                "observation.state": vectors(self.state, state_dim),
                "action": vectors(self.action, action_dim),
                "policy_action": vectors(self.policy_action, action_dim),
                "intervention": pa.array([d == "human" for d in self.driver], type=pa.bool_()),
                "driver": pa.array(self.driver, type=pa.string()),
                "subtask_index": pa.array(self.subtask_index, type=pa.int64()),
            }
        )


def fps_measured(timestamps: list[float], fps: float) -> dict[str, float]:
    """Mean over the episode; min and max over every window of one nominal second.

    A single frame interval jitters by milliseconds on any non-real-time machine, so the
    extremes are taken over windows of round(fps) intervals instead of single intervals.
    """
    t = np.asarray(timestamps, dtype=np.float64)
    if len(t) < 2 or t[-1] <= t[0]:
        return {"mean": float(fps), "min": float(fps), "max": float(fps)}
    mean = (len(t) - 1) / (t[-1] - t[0])
    window = max(1, round(fps))
    if len(t) <= window:
        return {"mean": round(mean, 3), "min": round(mean, 3), "max": round(mean, 3)}
    spans = t[window:] - t[:-window]
    rates = window / spans
    return {"mean": round(float(mean), 3), "min": round(float(rates.min()), 3), "max": round(float(rates.max()), 3)}


def quality_stats(state, fps: float) -> dict[str, float]:
    """How much and how smoothly the joints moved over one episode, from its observation.state rows.

    movement_sum is the sum over frames and joints of |state[t] - state[t-1]|, in the dataset's joint units.
    jerk_rms is the root mean square, over frames and joints, of the third finite difference of the joint positions times fps
    cubed, which is jerk in joint units per second cubed. An episode too short for a difference has 0 there.
    """
    positions = np.asarray(state, dtype=np.float64)
    if positions.ndim == 1:
        positions = positions.reshape(-1, 1)
    movement = float(np.abs(np.diff(positions, axis=0)).sum()) if len(positions) > 1 else 0.0
    jerk = np.diff(positions, n=3, axis=0) * float(fps) ** 3 if len(positions) > 3 else np.zeros((0, 1))
    return {"movement_sum": round(movement, 6), "jerk_rms": round(float(np.sqrt(np.mean(jerk**2))), 6) if jerk.size else 0.0}


def has_policy_action(driver: list[str], policy_action_null: list[bool]) -> bool:
    """True when the policy's own action is known wherever the policy drove, and at least once."""
    if all(policy_action_null):
        return False
    return not any(d == "policy" and null for d, null in zip(driver, policy_action_null))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _write_json(path: Path, value: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w") as f:
        json.dump(value, f, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class Bundle:
    def __init__(self, path: Path):
        self.path = path
        self.id = path.name

    @property
    def episode(self) -> dict:
        return json.loads((self.path / "episode.json").read_text())

    @property
    def manifest(self) -> dict:
        return json.loads((self.path / "manifest.json").read_text())

    def read_state(self) -> dict:
        return json.loads((self.path / "state.json").read_text())

    @property
    def state(self) -> State:
        return State(self.read_state()["state"])

    def set_state(self, state: State, **fields) -> None:
        current = self.read_state() if (self.path / "state.json").exists() else {"attempts": 0}
        current.update(fields)
        current["state"] = state.value
        current["updated_at"] = time.time()
        _write_json(self.path / "state.json", current)

    def note_failure(self, message: str) -> None:
        current = self.read_state()
        self.set_state(State(current["state"]), attempts=current.get("attempts", 0) + 1, last_error=message)

    def files(self) -> list[dict]:
        return self.manifest["files"]

    def drop_payload(self) -> None:
        (self.path / FRAMES_FILE).unlink(missing_ok=True)
        shutil.rmtree(self.path / "videos", ignore_errors=True)


def list_bundles(outbox: Path) -> list[Bundle]:
    if not outbox.is_dir():
        return []
    found = [Bundle(p) for p in outbox.iterdir() if (p / "state.json").exists()]
    return sorted(found, key=lambda b: b.episode["start"]["started_at"])


def begin(
    outbox: Path,
    *,
    start: dict,
    outcome: str,
    frames: FrameColumns,
    dataset_root: Path | None,
    episode_index: int,
    corrections: list[dict] | None = None,
    subtask_names: list[str] | None = None,
    failure_events: list[dict] | None = None,
) -> Bundle:
    """Write everything that does not need the videos. dataset_root None means "the directory holding the outbox"."""
    final = outbox / start["id"]
    if (final / "state.json").exists():
        return Bundle(final)
    tmp = outbox / f".tmp-{start['id']}"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    pq.write_table(frames.table(), tmp / FRAMES_FILE)
    _write_json(
        tmp / "episode.json",
        {
            "start": start,
            "outcome": outcome,
            "dataset_root": None if dataset_root is None else str(dataset_root),
            "episode_index": episode_index,
            **({} if corrections is None else {"corrections": corrections}),
            **({} if subtask_names is None else {"subtask_names": subtask_names}),
            **({"failure_events": failure_events} if failure_events else {}),
        },
    )
    _write_json(tmp / "state.json", {"state": State.BUILDING.value, "attempts": 0, "updated_at": time.time()})
    shutil.rmtree(final, ignore_errors=True)
    os.replace(tmp, final)
    return Bundle(final)


def finish(bundle: Bundle) -> None:
    """Cut the episode's videos out of its dataset and write the manifest. building -> pending."""
    if bundle.state is not State.BUILDING:
        return
    episode = bundle.episode
    start = episode["start"]
    root = Path(episode["dataset_root"]) if episode["dataset_root"] else bundle.path.parent.parent
    dataset = V3Dataset.open(root)
    episodes = dataset.episodes()
    index = episode["episode_index"]
    if index >= len(episodes):
        raise BundleError(f"Episode {index} is not in the dataset at {root}; it was not saved before the process stopped.")
    ref = episodes[index]

    table = pq.read_table(bundle.path / FRAMES_FILE)
    frames = table.num_rows
    if ref.length != frames:
        raise BundleError(f"Episode {index} has {ref.length} frames in the dataset at {root} but {frames} were logged.")

    cameras = []
    files = [FRAMES_FILE]
    for segment in ref.videos:
        name = segment.key.removeprefix(IMAGE_PREFIX)
        rel = f"videos/{name}.mp4"
        info = extract(segment.path, bundle.path / rel, segment.from_ts, segment.to_ts, frames, dataset.fps)
        cameras.append({"name": name, "frames": info.frames, "width": info.width, "height": info.height, "codec": info.codec})
        files.append(rel)

    driver = table["driver"].to_pylist()
    policy_null = table["policy_action"].is_null().to_pylist()
    timestamps = table["timestamp"].to_pylist()
    present = [c for c in table.column_names if table[c].null_count < frames]
    manifest = {
        "frames": frames,
        "fps_measured": fps_measured(timestamps, start["fps"]),
        "duration_s": round(timestamps[-1] - timestamps[0] + 1.0 / start["fps"], 6),
        "features_present": present + [IMAGE_PREFIX + c["name"] for c in cameras],
        "cameras": cameras,
        "drivers": run_length(driver),
        "has_policy_action": has_policy_action(driver, policy_null),
        "task": start["task"],
        "quality_stats": quality_stats(table["observation.state"].to_pylist(), start["fps"]),
        "files": [
            {"name": f, "size": (bundle.path / f).stat().st_size, "sha256": sha256_file(bundle.path / f)} for f in files
        ],
    }
    if "corrections" in episode:
        manifest["corrections"] = episode["corrections"]
    if "failure_events" in episode:
        manifest["failure_events"] = sorted(episode["failure_events"], key=lambda event: event["frame"])
    subtask = table["subtask_index"].to_pylist()
    # An episode whose loop never said a subtask sends nothing about subtasks, and the server cuts it by its own rules.
    if any(index is not None for index in subtask):
        manifest["subtasks"] = run_length(subtask)
        if "subtask_names" in episode:
            manifest["subtask_names"] = episode["subtask_names"]
    _write_json(bundle.path / "manifest.json", manifest)
    bundle.set_state(State.PENDING)


def recover(outbox: Path) -> None:
    """Finish bundles a stopped process left in "building". Skips when a logger is building right now."""
    with build_lock(outbox, blocking=False) as mine:
        if not mine:
            return
        for bundle in list_bundles(outbox):
            if bundle.state is State.BUILDING:
                try:
                    finish(bundle)
                except (BundleError, DatasetError) as err:
                    bundle.set_state(State.REFUSED, reasons=[str(err)], status=None)


def content_type(name: str) -> str:
    return "video/mp4" if name.endswith(".mp4") else "application/vnd.apache.parquet"
