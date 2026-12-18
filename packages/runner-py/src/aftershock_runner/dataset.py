"""Build the training dataset of a job from its export listing, with the SDK's export code."""

from __future__ import annotations

import math
import shutil
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Callable

from aftershock.bundle import sha256_file
from aftershock.errors import AftershockError
from aftershock.export import BuildOptions, Exported, write_dataset

from .protocol import DataOptions, JobClient


def count(n: int, noun: str) -> str:
    """count(1, "episode") -> "1 episode"; count(9, "episode") -> "9 episodes"."""
    return f"{n} {noun}" if n == 1 else f"{n} {noun}s"


@dataclass(frozen=True)
class Built:
    train: Exported
    val: Exported | None
    excluded: int

    def sentence(self) -> str:
        text = f"Training data: {count(self.train.episodes, 'episode')}, {count(self.train.frames, 'frame')}."
        if self.val is not None:
            text += f" Held out for validation: {count(self.val.episodes, 'episode')}, {count(self.val.frames, 'frame')}."
        else:
            text += " Nothing is held out for validation."
        if self.excluded:
            text += f" Left out because they are marked excluded: {count(self.excluded, 'run')}."
        return text

    def wire(self) -> dict:
        return {
            "episodes": self.train.episodes,
            "frames": self.train.frames,
            "heldout_episodes": 0 if self.val is None else self.val.episodes,
            "heldout_frames": 0 if self.val is None else self.val.frames,
            "excluded_runs": self.excluded,
        }


def split_holdout(episodes: list[dict], fraction: float) -> tuple[list[dict], list[dict]]:
    """(train, held out): the last ceil(fraction * n) demo episodes are held out.

    An episode is a demo when the listing marks it `demo: true`. A listing that marks none treats every
    episode as one. At least one episode always stays in training.
    """
    marked = [e for e in episodes if e.get("demo")]
    demos = marked or episodes
    count = min(math.ceil(fraction * len(demos)), len(episodes) - 1) if fraction > 0 else 0
    held = demos[len(demos) - count:] if count > 0 else []
    held_ids = {e["run_id"] for e in held}
    return [e for e in episodes if e["run_id"] not in held_ids], held


def build_options(options: DataOptions) -> BuildOptions:
    return BuildOptions(
        trim_before_takeover_s=options.trim_before_takeover_s,
        rescue_weight=options.rescue_weight,
        include_recovery=options.include_recovery,
        drop_intervention=options.drop_intervention,
    )


def _download(client: JobClient, episode: dict, into: Path) -> None:
    for f in episode["files"]:
        name = PurePosixPath(f["name"])
        if name.is_absolute() or ".." in name.parts:
            raise AftershockError(f'Run {episode["run_id"]} lists a file with an unsafe name: {f["name"]!r}.')
        target = into / name
        client.download(f["url"], target)
        if f.get("sha256") and sha256_file(target) != f["sha256"]:
            raise AftershockError(f'The file "{f["name"]}" of run {episode["run_id"]} arrived damaged (its hash does not match).')


def build(
    client: JobClient,
    listing: dict,
    options: DataOptions,
    holdout_fraction: float,
    out: Path,
    repo_id: str,
    on_run: Callable[[str], None] = lambda line: None,
) -> Built:
    """Writes out/train and, when episodes are held out, out/val. `on_run` gets one line per run and may raise to stop."""
    episodes = listing["episodes"]
    if not episodes:
        raise AftershockError("The job has no runs to train on: none of its runs has stored files.")
    kept = [e for e in episodes if not e.get("excluded")]
    if not kept:
        raise AftershockError("The job has no runs to train on: every run in it is excluded.")
    train, held = split_holdout(kept, holdout_fraction)
    shutil.rmtree(out, ignore_errors=True)
    downloads = out / "downloads"

    def sources(part: list[dict], what: str):
        for i, episode in enumerate(part):
            on_run(f"{what}: run {i + 1} of {len(part)} ({episode['frames']} frames)")
            run_dir = downloads / episode["run_id"]
            _download(client, episode, run_dir)
            yield {**episode, "id": episode["run_id"]}, run_dir
            shutil.rmtree(run_dir)

    built_options = build_options(options)
    built_train = write_dataset(out / "train", repo_id, sources(train, "Building the training data"), built_options)
    built_val = None
    if held:
        built_val = write_dataset(out / "val", repo_id + "-val", sources(held, "Building the held-out data"), built_options)
    shutil.rmtree(downloads, ignore_errors=True)
    return Built(built_train, built_val, len(episodes) - len(kept))
