"""Write a LeRobotDataset v3 with H.264 video through lerobot's own writer."""

from __future__ import annotations

import json
import time
from pathlib import Path

from .errors import DatasetError

SIDECAR = "meta/aftershock_episodes.jsonl"


def _same_features(declared: dict, on_disk: dict) -> bool:
    def shape(features):
        return {k: (v["dtype"], tuple(v["shape"])) for k, v in features.items()}

    auto = {"timestamp", "frame_index", "episode_index", "index", "task_index"}
    return shape(declared) == shape({k: v for k, v in on_disk.items() if k not in auto})


class V3Writer:
    """Create the dataset at root, or append to the one already there.

    The dataset is finalized after every episode so it always loads, which closes lerobot's
    parquet writers. Appending the next episode therefore goes through LeRobotDataset.resume.
    """

    def __init__(self, root: Path, repo_id: str, fps: int, features: dict, robot_type: str | None):
        from lerobot.configs.video import RGBEncoderConfig
        from lerobot.datasets.lerobot_dataset import LeRobotDataset

        self.root, self.repo_id = root, repo_id
        self._cls = LeRobotDataset
        self._options = dict(
            rgb_encoder=RGBEncoderConfig(vcodec="h264"),
            streaming_encoding=True,
            encoder_queue_maxsize=60,
        )
        # libx264 prints its statistics to stderr at info level for every episode.
        import av.logging

        av.logging.set_libav_level(av.logging.ERROR)
        if (root / "meta" / "info.json").exists():
            on_disk = json.loads((root / "meta" / "info.json").read_text())
            if not _same_features(features, on_disk["features"]) or on_disk["fps"] != fps:
                raise DatasetError(
                    f"The dataset at {root} was recorded with other cameras, joint counts or fps than this frame. "
                    "Pass a new root=... to Logger to start a separate dataset."
                )
            self._ds = self._resume()
        else:
            if root.exists() and any(p.name != "outbox" for p in root.iterdir()):
                raise DatasetError(f"{root} exists and is not a LeRobot dataset. Pass an empty or new root=... to Logger.")
            outbox = self._set_aside_outbox()
            self._ds = LeRobotDataset.create(
                repo_id, fps=fps, features=features, root=root, robot_type=robot_type, **self._options
            )
            if outbox is not None:
                outbox.rename(root / "outbox")

    def _set_aside_outbox(self) -> Path | None:
        """lerobot refuses to create into an existing directory."""
        if not self.root.exists():
            return None
        aside = None
        if (self.root / "outbox").exists():
            aside = self.root.with_name(self.root.name + ".outbox-moving")
            (self.root / "outbox").rename(aside)
        self.root.rmdir()
        return aside

    def _resume(self):
        return self._cls.resume(self.repo_id, root=self.root, **self._options)

    @property
    def num_episodes(self) -> int:
        return self._ds.meta.total_episodes

    def _encoder(self):
        return getattr(getattr(self._ds, "writer", None), "_streaming_encoder", None)

    def add(self, frame: dict) -> None:
        # lerobot drops a frame when an encoder queue stays full for 0.1 s. A missing video frame
        # would shift every later frame against its joint row, so wait for room instead.
        queues = getattr(self._encoder(), "_frame_queues", None) or {}
        deadline = time.monotonic() + 30.0
        while any(q.full() for q in queues.values()) and time.monotonic() < deadline:
            time.sleep(0.001)
        self._ds.add_frame(frame)

    def dropped_frames(self) -> int:
        return sum((getattr(self._encoder(), "_dropped_frames", None) or {}).values())

    def discard(self) -> None:
        self._ds.clear_episode_buffer()

    def save(self, *, loadable: bool = True) -> None:
        """Save the open episode. With loadable, the dataset on disk is finalized and still accepts the next one."""
        self._ds.save_episode()
        if loadable:
            self._ds.finalize()
            self._ds = self._resume()

    def close(self) -> None:
        self._ds.finalize()


def append_sidecar(root: Path, record: dict) -> None:
    path = root / SIDECAR
    with path.open("a") as f:
        f.write(json.dumps(record) + "\n")


def read_sidecar(root: Path) -> list[dict]:
    path = root / SIDECAR
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
