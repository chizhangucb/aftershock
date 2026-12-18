"""Load a dataset written by `aftershock export` with LeRobot and print what it carries.

    python verify_export.py <repo_id> <root> [--no-intervention]

Exits 1 when the dataset does not load or a column the export promises is missing.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from lerobot.datasets.lerobot_dataset import LeRobotDataset

repo_id, root = sys.argv[1], Path(sys.argv[2])
kept = "--no-intervention" not in sys.argv

ds = LeRobotDataset(repo_id, root=root)
features = sorted(ds.meta.features)
print(f"loaded {repo_id} from {root}: {ds.num_episodes} episodes, {ds.num_frames} frames, {ds.fps} fps")
print("features:", ", ".join(features))

wanted = {"driver", "policy_action", "subtask_index", "next.success"} | ({"intervention"} if kept else set())
missing = wanted - set(features)
assert not missing, f"missing columns: {sorted(missing)}"
assert kept == ("intervention" in features), "the intervention column is there exactly when it was kept"

table = ds.hf_dataset.with_format(None)
episodes = table["episode_index"]
drivers = table["driver"]
subtasks = [int(v[0]) if isinstance(v, list) else int(v) for v in table["subtask_index"]]
success = [bool(v[0]) if isinstance(v, list) else bool(v) for v in table["next.success"]]
intervention = [bool(v[0]) if isinstance(v, list) else bool(v) for v in table["intervention"]] if kept else None
sidecar = [json.loads(line) for line in (root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]
labels = json.loads((root / "meta" / "aftershock_subtasks.json").read_text())["labels"]
print("subtask labels:", labels)
for row in sidecar:
    index = row["episode_index"]
    frames = [i for i, e in enumerate(episodes) if int(e) == index]
    human = sum(drivers[i] == "human" for i in frames)
    line = (
        f"episode {index}: {len(frames)} frames, outcome {row['outcome']} (logger said {row['episode_outcome']}), "
        f"fail {row['fail']}, human-driven frames {human}, subtask_index values {sorted({subtasks[i] for i in frames})}, "
        f"next.success on the last frame {success[frames[-1]]}"
    )
    if kept:
        assert [intervention[i] for i in frames] == [drivers[i] == "human" for i in frames], "intervention is true exactly on human frames"
        line += f", intervention true on {sum(intervention[i] for i in frames)} frames"
    assert success[frames[-1]] == (row["outcome"] in ("autonomous_success", "completed_with_help"))
    assert len(frames) == row["frames"]
    print(line)

item = ds[0]
print("first frame keys:", ", ".join(sorted(item)))
print("camera frames:", {k: tuple(v.shape) for k, v in item.items() if k.startswith("observation.images.")})
print("OK")
