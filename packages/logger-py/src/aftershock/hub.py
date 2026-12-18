"""Import a LeRobotDataset v3 from the Hugging Face Hub: one AfterShock run per episode."""

from __future__ import annotations

import uuid
from pathlib import Path

from .bundle import Bundle
from .errors import AftershockError, DatasetError
from .from_v3 import Mapping, bundle_episode
from .v3 import V3Dataset


def parse_episodes(text: str | None) -> list[int] | None:
    """ "0,3-5" -> [0, 3, 4, 5]"""
    if not text:
        return None
    out: list[int] = []
    for part in text.split(","):
        try:
            if "-" in part:
                first, last = (int(x) for x in part.split("-", 1))
                out.extend(range(first, last + 1))
            else:
                out.append(int(part))
        except ValueError:
            raise AftershockError(f'--episodes takes numbers and ranges such as "0,3-5", got "{text}".') from None
    return sorted(set(out))


def download(repo_id: str, episodes: list[int] | None) -> Path:
    """Fetch the metadata, then only the data and video files the chosen episodes sit in. No token is sent."""
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import HfHubHTTPError, RepositoryNotFoundError

    try:
        root = Path(snapshot_download(repo_id, repo_type="dataset", token=False, allow_patterns=["meta/**"]))
        dataset = V3Dataset.open(root, repo_id)
        wanted = select(dataset, episodes)
        files = {ref.data_path for ref in wanted} | {v.path for ref in wanted for v in ref.videos}
        patterns = sorted(p.relative_to(root).as_posix() for p in files)
        return Path(snapshot_download(repo_id, repo_type="dataset", token=False, allow_patterns=["meta/**", *patterns]))
    except RepositoryNotFoundError:
        raise DatasetError(
            f'There is no public dataset "{repo_id}" on the Hugging Face Hub. Private datasets cannot be imported yet.'
        ) from None
    except HfHubHTTPError as err:
        raise DatasetError(f'Could not download "{repo_id}" from the Hugging Face Hub: {err}') from None


def select(dataset: V3Dataset, episodes: list[int] | None):
    refs = dataset.episodes()
    if episodes is None:
        return refs
    missing = [i for i in episodes if i >= len(refs) or i < 0]
    if missing:
        raise DatasetError(f"The dataset has episodes 0 to {len(refs) - 1}. There is no episode {missing[0]}.")
    return [refs[i] for i in episodes]


def revision_of(root: Path) -> str | None:
    """The Hub commit a downloaded dataset is at: the Hub cache keeps each one in snapshots/<commit>. None for any other directory."""
    return root.name if root.parent.name == "snapshots" else None


def import_dataset(
    root: Path,
    repo_id: str,
    outbox: Path,
    *,
    station: str,
    episodes: list[int] | None = None,
    driver: str = "human",
    outcome: str = "success",
) -> list[Bundle]:
    dataset = V3Dataset.open(root, repo_id)
    mapping = Mapping(station=station, source="import", driver_default=driver, outcome_default=outcome)
    refs = select(dataset, episodes)
    # Read every chosen episode before the first bundle exists, so a damaged dataset is not half imported.
    for ref in refs:
        dataset.rows(ref)
    revision = revision_of(root)
    made = []
    for ref in refs:
        # What an imported episode is: the dataset, its revision and the episode number. The server keeps one run per
        # station for it, and the id is made from the same words, so importing twice is a replay from any machine.
        source_ref = f"{repo_id}@{revision}#{ref.index}" if revision else f"{repo_id}#{ref.index}"
        episode_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"aftershock:import:{station}:{source_ref}"))
        made.append(bundle_episode(outbox, dataset, ref, episode_id=episode_id, source_ref=source_ref, mapping=mapping))
    return made
