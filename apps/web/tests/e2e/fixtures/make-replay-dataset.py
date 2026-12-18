"""Writes the recording the Run screen's behavior tests replay: one 240-frame episode at 30 fps with cameras top and wrist.

Usage: python make-replay-dataset.py <directory> [--subtasks] [--frames N]. Needs aftershock-logger.

With --subtasks the recording also says which subtask each frame belongs to, the way an annotated LeRobot dataset does: a
`subtask_index` column and the names in meta/subtasks.parquet. Frames 0 to 119 are "dust top shelf", 120 to 149 have none
(-1), 150 to 239 are "pick up duster".
"""

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from aftershock import Logger

SUBTASKS = ["pick up duster", "dust top shelf"]

root = sys.argv[1]
frames = int(sys.argv[sys.argv.index("--frames") + 1]) if "--frames" in sys.argv else 240
with Logger(station="so101-01", task="Pick up the tube by the cap and lift it", root=root, upload=False) as log:
    for i in range(frames):
        obs = {"observation.state": np.arange(6, dtype=np.float32) + i}
        for n, name in enumerate(("top", "wrist")):
            image = np.zeros((48, 64, 3), dtype=np.uint8)
            image[:, :, n % 3] = (i * 10) % 256
            image[:24, :32] = 255 - (i * 10) % 256
            obs[f"observation.images.{name}"] = image
        log.frame(obs, np.arange(6, dtype=np.float32) + i + 1, driver="policy")
    log.end(outcome="success")

if "--subtasks" in sys.argv[2:]:
    (data,) = sorted(Path(root, "data").glob("chunk-*/file-*.parquet"))
    table = pq.read_table(data)
    pq.write_table(table.append_column("subtask_index", pa.array([1] * 120 + [-1] * 30 + [0] * 90, type=pa.int64())), data)
    pd.DataFrame({"subtask_index": range(len(SUBTASKS))}, index=pd.Index(SUBTASKS, name="subtask")).to_parquet(Path(root, "meta", "subtasks.parquet"))
    info = json.loads(Path(root, "meta", "info.json").read_text())
    info["features"]["subtask_index"] = {"dtype": "int64", "shape": [1], "names": None}
    Path(root, "meta", "info.json").write_text(json.dumps(info, indent=4))
