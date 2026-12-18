"""Read a LeRobotDataset v3 directory with pyarrow only.

Import, the rollout adapter and the logger's own bundle step all need "episode N: its rows and where
its video sits". Doing that without lerobot keeps those paths free of torch and gives one place for
readable errors about broken datasets.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from .errors import DatasetError

INTERVENTION_COLUMNS = (
    "intervention",
    "is_intervention",
    "complementary_info.is_intervention",
    "observation.intervention",
)

V21_STEP = (
    "This dataset is in the older v2.1 format. Convert it once with the official LeRobot converter, "
    "then import the result:\n"
    "  python -m lerobot.scripts.convert_dataset_v21_to_v30 --repo-id={repo_id}\n"
    "The converter writes v3.0 (and pushes it to the Hub under the same repo_id unless you pass --push-to-hub=false)."
)


@dataclass(frozen=True)
class VideoSegment:
    key: str
    path: Path
    from_ts: float
    to_ts: float


@dataclass(frozen=True)
class EpisodeRef:
    index: int
    length: int
    tasks: tuple[str, ...]
    data_path: Path
    videos: tuple[VideoSegment, ...]


def _read_parquet(path: Path, root: Path, columns: list[str] | None = None) -> pa.Table:
    rel = path.relative_to(root) if path.is_relative_to(root) else path
    if not path.exists():
        raise DatasetError(f"The dataset at {root} is missing the file {rel}.")
    try:
        return pq.read_table(path, columns=columns)
    except (pa.ArrowInvalid, OSError) as err:
        raise DatasetError(
            f"The dataset at {root} cannot be read: {rel} is not a complete parquet file ({str(err).splitlines()[0]}). "
            "This happens when a recording was pushed or copied before LeRobot's dataset.finalize() ran. "
            "Ask the owner to finalize and push it again, or pick another dataset."
        ) from None


class V3Dataset:
    def __init__(self, root: Path, info: dict):
        self.root = root
        self.info = info
        self.fps: float = info["fps"]
        self.features: dict[str, dict] = info["features"]
        self.robot_type: str | None = info.get("robot_type")
        self.video_keys = [k for k, f in self.features.items() if f.get("dtype") == "video"]
        self._episodes: list[EpisodeRef] | None = None
        self._tasks: dict[int, str] | None = None
        # The data file read last. Episodes are read in order and neighbours share a file.
        self._data: dict[Path, pa.Table] = {}

    @classmethod
    def open(cls, root: str | Path, repo_id: str | None = None) -> "V3Dataset":
        root = Path(root)
        info_path = root / "meta" / "info.json"
        if not info_path.exists():
            raise DatasetError(f"{root} is not a LeRobot dataset: meta/info.json is missing.")
        try:
            info = json.loads(info_path.read_text())
        except json.JSONDecodeError:
            raise DatasetError(f"{root} has a meta/info.json that is not valid JSON.") from None
        version = str(info.get("codebase_version", ""))
        if version.startswith("v2"):
            raise DatasetError(V21_STEP.format(repo_id=repo_id or "<repo_id>"))
        if not version.startswith("v3"):
            raise DatasetError(f"{root} says codebase_version {version!r}. Only LeRobotDataset v3.0 is supported.")
        return cls(root, info)

    def intervention_column(self) -> str | None:
        return next((c for c in INTERVENTION_COLUMNS if c in self.features), None)

    def tasks(self) -> dict[int, str]:
        if self._tasks is None:
            table = _read_parquet(self.root / "meta" / "tasks.parquet", self.root)
            name = "task" if "task" in table.column_names else "__index_level_0__"
            if name not in table.column_names or "task_index" not in table.column_names:
                raise DatasetError(f"The dataset at {self.root} has a meta/tasks.parquet without task names.")
            self._tasks = dict(zip(table["task_index"].to_pylist(), table[name].to_pylist()))
        return self._tasks

    def subtasks(self) -> list[str] | None:
        """The names the dataset's `subtask_index` column counts through, in index order. None when the dataset names none.

        LeRobot keeps them in meta/subtasks.parquet; a dataset AfterShock exported keeps them in meta/aftershock_subtasks.json.
        """
        listed = self.root / "meta" / "subtasks.parquet"
        exported = self.root / "meta" / "aftershock_subtasks.json"
        if listed.is_file():
            table = _read_parquet(listed, self.root)
            name = "subtask" if "subtask" in table.column_names else "__index_level_0__"
            if name not in table.column_names or "subtask_index" not in table.column_names:
                raise DatasetError(f"The dataset at {self.root} has a meta/subtasks.parquet without subtask names.")
            by_index = dict(zip(table["subtask_index"].to_pylist(), table[name].to_pylist()))
            if sorted(by_index) != list(range(len(by_index))):
                raise DatasetError(f"The meta/subtasks.parquet of the dataset at {self.root} does not number its subtasks from 0 without a gap.")
            return [str(by_index[i]) for i in range(len(by_index))]
        if exported.is_file():
            return [str(label) for label in json.loads(exported.read_text())["labels"]]
        return None

    def episodes(self) -> list[EpisodeRef]:
        if self._episodes is None:
            files = sorted((self.root / "meta" / "episodes").glob("chunk-*/file-*.parquet"))
            if not files:
                raise DatasetError(f"The dataset at {self.root} has no episodes yet (meta/episodes is empty).")
            rows: list[dict] = []
            for f in files:
                table = _read_parquet(f, self.root)
                keep = [c for c in table.column_names if not c.startswith("stats/")]
                rows.extend(table.select(keep).to_pylist())
            rows.sort(key=lambda r: r["episode_index"])
            total = self.info.get("total_episodes")
            if total is not None and total != len(rows):
                raise DatasetError(
                    f"The dataset at {self.root} is incomplete: meta/info.json counts {total} episodes but the episode "
                    f"index lists {len(rows)}. This happens when a recording was pushed or copied before LeRobot's "
                    "dataset.finalize() ran. Ask the owner to finalize and push it again, or pick another dataset."
                )
            self._episodes = [self._episode(r) for r in rows]
        return self._episodes

    def _episode(self, row: dict) -> EpisodeRef:
        data = self.info["data_path"].format(chunk_index=row["data/chunk_index"], file_index=row["data/file_index"])
        videos = []
        for key in self.video_keys:
            path = self.info["video_path"].format(
                video_key=key,
                chunk_index=row[f"videos/{key}/chunk_index"],
                file_index=row[f"videos/{key}/file_index"],
            )
            videos.append(
                VideoSegment(key, self.root / path, row[f"videos/{key}/from_timestamp"], row[f"videos/{key}/to_timestamp"])
            )
        return EpisodeRef(
            index=row["episode_index"],
            length=row["length"],
            tasks=tuple(row.get("tasks") or ()),
            data_path=self.root / data,
            videos=tuple(videos),
        )

    def rows(self, episode: EpisodeRef) -> pa.Table:
        if episode.data_path not in self._data:
            self._data = {episode.data_path: _read_parquet(episode.data_path, self.root)}
        table = self._data[episode.data_path]
        table = table.filter(pc.equal(table["episode_index"], episode.index)).sort_by("frame_index")
        if table.num_rows != episode.length:
            raise DatasetError(
                f"Episode {episode.index} of the dataset at {self.root} should have {episode.length} frames "
                f"but its data file holds {table.num_rows}."
            )
        return table
