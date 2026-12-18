"""Reference adapter: feed episodes that `lerobot-rollout` records to Watch mode, with no change to user code.

lerobot keeps its parquet files open while it records and writes their footers when a file is closed
(at finalize, or when a file fills up). An episode is therefore picked up once lerobot has closed the
files it sits in, which for a short session means when the session ends.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .bundle import Bundle
from .client import IngestClient
from .errors import DatasetError
from .from_v3 import Mapping, bundle_episode
from .uploader import Pass, run_pass
from .v3 import V3Dataset


@dataclass
class Scan:
    new: list[Bundle] = field(default_factory=list)
    waiting: str | None = None


def scan(dataset_dir: Path, outbox: Path, mapping: Mapping) -> Scan:
    """Bundle every readable episode that has no bundle yet."""
    result = Scan()
    try:
        dataset = V3Dataset.open(dataset_dir)
        refs = dataset.episodes()
    except DatasetError as err:
        result.waiting = str(err)
        return result
    where = dataset_dir.resolve()
    for ref in refs:
        episode_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"aftershock:rollout:{where}:{ref.index}:{mapping.station}"))
        if (outbox / episode_id / "state.json").exists():
            continue
        try:
            result.new.append(
                bundle_episode(
                    outbox, dataset, ref, episode_id=episode_id,
                    source_ref=f"lerobot-rollout:{dataset_dir.name}#{ref.index}", mapping=mapping,
                )
            )
        except DatasetError as err:
            result.waiting = str(err)
            break
    return result


def follow(
    dataset_dir: Path,
    outbox: Path,
    mapping: Mapping,
    client: IngestClient | None,
    *,
    interval: float = 2.0,
    once: bool = False,
    report: Callable[[str], None] = print,
    should_stop: Callable[[], bool] = lambda: False,
) -> None:
    said_waiting = None
    while True:
        found = scan(dataset_dir, outbox, mapping)
        for made in found.new:
            report(f"episode {made.episode['episode_index']}: {made.manifest['frames']} frames, queued as {made.id}")
        if found.waiting and found.waiting != said_waiting:
            report(f"waiting: {found.waiting}")
            said_waiting = found.waiting
        if client is not None:
            result: Pass = run_pass(outbox, client)
            for episode_id in result.ended:
                report(f"uploaded {episode_id}")
            for episode_id in result.refused:
                report(f"refused {episode_id}: {'; '.join(Bundle(outbox / episode_id).read_state().get('reasons') or [])}")
            if result.error:
                report(f"upload is waiting: {result.error}")
        if once or should_stop():
            return
        time.sleep(interval)
