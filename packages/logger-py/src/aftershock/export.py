"""Write an AfterShock pack as a LeRobotDataset v3 that lerobot-train and openpi can read."""

from __future__ import annotations

import json
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
import pyarrow.parquet as pq

from .bundle import FRAMES_FILE, sha256_file
from .client import IngestClient
from .errors import AftershockError
from .schema import Camera, Layout
from .video import decode, probe
from .writer import V3Writer, append_sidecar

HUMAN_KINDS = ("correction", "recovery")
SUCCESS = ("autonomous_success", "completed_with_help")


@dataclass
class Exported:
    root: Path
    repo_id: str
    episodes: int
    frames: int
    features: list[str]

    def commands(self) -> str:
        name = self.repo_id.split("/")[-1]
        return (
            "Train SmolVLA with LeRobot:\n"
            f"  lerobot-train --dataset.repo_id={self.repo_id} --dataset.root={self.root} "
            f"--policy.path=lerobot/smolvla_base --policy.push_to_hub=false "
            f"--output_dir=outputs/train/{name} --job_name={name}\n"
            "\n"
            "Train pi0.5 with openpi (in your openpi checkout, after pointing a TrainConfig's LeRobot data config\n"
            f'at repo_id "{self.repo_id}" stored in {self.root}):\n'
            "  uv run scripts/compute_norm_stats.py --config-name <your_config>\n"
            f"  uv run scripts/train.py <your_config> --exp-name={name}"
        )


def find_pack(packs: list[dict], pack_id: str) -> list[str]:
    for pack in packs:
        if pack["id"] == pack_id:
            return [run["id"] for run in pack["runs"]]
    known = ", ".join(p["id"] for p in packs) or "none"
    raise AftershockError(f"The station has no pack with id {pack_id}. Its packs: {known}.")


def _fetch(client: IngestClient, run_id: str, into: Path) -> None:
    files = client.run_files(run_id)
    if not files:
        raise AftershockError(
            f"Run {run_id} has no stored files, so it cannot be exported. Only runs that came from the logger or an import have them."
        )
    for f in files:
        target = into / f["name"]
        client.download(f["url"], target)
        if sha256_file(target) != f["sha256"]:
            raise AftershockError(f'The file "{f["name"]}" of run {run_id} arrived damaged (its hash does not match).')


def _per_frame(run: dict, n: int, labels: list[str]) -> tuple[list[bool], list[int]]:
    """Who drove and which subtask, per frame, from the run's segments as Review last saved them."""
    human = [False] * n
    for segment in run["drive"]:
        if segment["kind"] in HUMAN_KINDS:
            human[segment["start"] : segment["end"]] = [True] * (min(segment["end"], n) - segment["start"])
    subtask = [-1] * n
    for segment in run["subtask"]:
        # A segment nobody has named is no subtask: its frames keep -1.
        if not segment["label"]:
            continue
        if segment["label"] not in labels:
            labels.append(segment["label"])
        subtask[segment["start"] : segment["end"]] = [labels.index(segment["label"])] * (min(segment["end"], n) - segment["start"])
    return human, subtask


@dataclass(frozen=True)
class BuildOptions:
    """Which frames of a run go into a training dataset, and with what weight."""

    trim_before_takeover_s: float = 0.0
    rescue_weight: float | None = None  # None writes no sample_weight column
    include_recovery: bool = True
    drop_intervention: bool = False


def plan_frames(
    drive: list[dict], n: int, fps: float, options: BuildOptions, drop: Iterable[dict] = ()
) -> tuple[list[bool], list[float]]:
    """(keep, weight) per frame.

    Dropped: the policy-driven frames in the trim window before each human segment, recovery
    segments when they are left out, and the frame ranges in `drop` ({start, end}, end not included),
    which is how a training job leaves out a correction that began with a jump.
    Human frames that stay weigh rescue_weight, every other frame 1.

    A run with no policy segment is a demonstration, not a rescue: nothing was taken over, so its
    recovery frames stay and its frames weigh 1.
    """
    human = [False] * n
    keep = [True] * n
    for span in drop:
        start, end = max(0, span["start"]), min(span["end"], n)
        keep[start:end] = [False] * max(0, end - start)
    if not any(segment["kind"] == "policy" for segment in drive):
        return keep, [1.0] * n
    for segment in drive:
        start, end = max(0, segment["start"]), min(segment["end"], n)
        if segment["kind"] in HUMAN_KINDS:
            human[start:end] = [True] * (end - start)
        if segment["kind"] == "recovery" and not options.include_recovery:
            keep[start:end] = [False] * (end - start)
    window = round(options.trim_before_takeover_s * fps)
    for segment in drive:
        if segment["kind"] in HUMAN_KINDS:
            for i in range(max(0, segment["start"] - window), min(segment["start"], n)):
                if not human[i]:
                    keep[i] = False
    rescue = 1.0 if options.rescue_weight is None else float(options.rescue_weight)
    return keep, [rescue if h else 1.0 for h in human]


def kept_pieces(keep: list[bool]) -> list[range]:
    """[True, True, False, True] -> [range(0, 2), range(3, 4)]"""
    pieces: list[range] = []
    start = None
    for i, k in enumerate([*keep, False]):
        if k and start is None:
            start = i
        elif not k and start is not None:
            pieces.append(range(start, i))
            start = None
    return pieces


def write_dataset(
    out: Path,
    repo_id: str,
    sources: Iterable[tuple[dict, Path]],
    options: BuildOptions = BuildOptions(),
) -> Exported:
    """Write runs as one LeRobotDataset v3 at `out`.

    A source is (run, directory): the run as GET /runs/{id} describes it (id, task, fps, outcome, drive,
    subtask, and `drop` when a training job's listing leaves frame ranges out) and a directory holding its frames.parquet and videos/<camera>.mp4. A run whose frames are
    dropped in the middle becomes one episode per kept stretch, so no action chunk spans a cut.
    """
    if out.exists() and any(out.iterdir()):
        raise AftershockError(f"{out} is not empty. Choose a new directory for --out.")
    if out.exists():
        out.rmdir()
    writer: V3Writer | None = None
    layout: Layout | None = None
    labels: list[str] = []
    frames_total = 0
    episodes = 0
    features: dict = {}
    for run, run_dir in sources:
        run_id = run["id"]
        table = pq.read_table(run_dir / FRAMES_FILE)
        videos = sorted((run_dir / "videos").glob("*.mp4"))
        if not videos:
            raise AftershockError(f"Run {run_id} has no camera video.")
        sizes = {v.stem: probe(v) for v in videos}
        this = Layout(
            state_dim=table.schema.field("observation.state").type.list_size,
            action_dim=table.schema.field("action").type.list_size,
            cameras=tuple(Camera(name, info.height, info.width) for name, info in sizes.items()),
        )
        fps = run["fps"]
        n = table.num_rows
        human, subtask = _per_frame(run, n, labels)
        keep, weight = plan_frames(run["drive"], n, fps, options, run.get("drop") or ())
        pieces = kept_pieces(keep)
        if not pieces:
            continue
        if writer is None:
            layout = this
            first_fps = fps
            features = layout.features()
            features["subtask_index"] = {"dtype": "int64", "shape": (1,), "names": None}
            features["driver"] = {"dtype": "string", "shape": (1,), "names": None}
            if options.rescue_weight is not None:
                features["sample_weight"] = {"dtype": "float32", "shape": (1,), "names": None}
            if options.drop_intervention:
                del features["intervention"]
            writer = V3Writer(out, repo_id, int(round(fps)), features, run.get("robot_type"))
        elif this != layout or int(round(fps)) != int(round(first_fps)):
            raise AftershockError(
                f"Run {run_id} does not fit the other runs in this pack. Expected {layout.describe()}. "
                f"Got {this.describe()}. Frame rates: {first_fps} and {fps}. Export it in a pack of its own."
            )

        ends = {piece.stop - 1 for piece in pieces}
        state = table["observation.state"].to_pylist()
        action = table["action"].to_pylist()
        policy = table["policy_action"].to_pylist()
        success = run["outcome"] in SUCCESS
        streams = {name: decode(path, fps=fps) for name, path in ((v.stem, v) for v in videos)}
        for i in range(n):
            images = {name: next(stream) for name, stream in streams.items()}
            if not keep[i]:
                continue
            row = {
                "observation.state": np.asarray(state[i], dtype=np.float32),
                "action": np.asarray(action[i], dtype=np.float32),
                "policy_action": np.asarray(
                    policy[i] if policy[i] is not None else [np.nan] * layout.action_dim, dtype=np.float32
                ),
                "intervention": np.array([human[i]], dtype=bool),
                "subtask_index": np.array([subtask[i]], dtype=np.int64),
                "driver": "human" if human[i] else "policy",
                "next.success": np.array([success and i == n - 1], dtype=bool),
                "task": run["task"],
            }
            if options.rescue_weight is not None:
                row["sample_weight"] = np.array([weight[i]], dtype=np.float32)
            if options.drop_intervention:
                del row["intervention"]
            for name, image in images.items():
                row[f"observation.images.{name}"] = image
            writer.add(row)
            if i in ends:
                # One finalize at the end lets lerobot pack the episodes into shared files.
                writer.save(loadable=False)
        if writer.dropped_frames():
            raise AftershockError("The video encoder dropped frames during export. Run the export again.")
        events = sorted(run.get("events") or [], key=lambda event: event["frame"])
        for piece in pieces:
            record = {
                "episode_index": episodes,
                "run_id": run_id,
                "outcome": run["outcome"],
                "episode_outcome": run.get("episode_outcome"),
                "fail": run.get("fail"),
                # Frames count from the start of this episode. An event on a frame the options dropped is not in any episode.
                "failure_events": [{"kind": e["kind"], "frame": e["frame"] - piece.start} for e in events if e["frame"] in piece],
                "task": run["task"],
                "frames": len(piece),
            }
            if len(piece) != n:
                record["from_frame"] = piece.start
            append_sidecar(out, record)
            episodes += 1
            frames_total += len(piece)
    if writer is None:
        raise AftershockError("No frames are left to export after the options were applied.")
    writer.close()
    (out / "meta" / "aftershock_subtasks.json").write_text(json.dumps({"labels": labels}, indent=1))
    return Exported(out, repo_id, episodes, frames_total, sorted(features))


def export_pack(
    client: IngestClient,
    *,
    station: str,
    pack_id: str,
    out: Path,
    drop_intervention: bool = False,
) -> Exported:
    run_ids = find_pack(client.packs(station), pack_id)
    if not run_ids:
        raise AftershockError(f"Pack {pack_id} has no runs to export.")
    work = Path(tempfile.mkdtemp(prefix="aftershock-export-"))

    def sources():
        for run_id in run_ids:
            run_dir = work / run_id
            _fetch(client, run_id, run_dir)
            yield {**client.run(run_id), "id": run_id}, run_dir
            shutil.rmtree(run_dir)

    try:
        return write_dataset(
            out, f"aftershock/pack-{pack_id[:8]}", sources(), BuildOptions(drop_intervention=drop_intervention)
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
