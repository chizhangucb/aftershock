"""Writes the frames.parquet fixture of the Review chart tests with the columns and types of aftershock.bundle.FrameColumns.table().

684 frames, 6 joints. The policy drives frames 0 to 399 and a human drives 400 to 683. While the human drives, the policy keeps
proposing its own action, so the sent action and the policy action part ways at frame 400.
"""
import math
import sys

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

N, D, TAKE = 684, 6, 400
t = np.arange(N) / 30.0
state = np.stack([np.sin(t * (0.4 + 0.15 * j) + j) * (0.5 + 0.1 * j) for j in range(D)], axis=1).astype(np.float32)
policy = np.stack([np.sin((t + 0.1) * (0.4 + 0.15 * j) + j) * (0.5 + 0.1 * j) for j in range(D)], axis=1).astype(np.float32)
action = policy.copy()
action[TAKE:] += np.linspace(0.0, 0.6, N - TAKE, dtype=np.float32)[:, None]
driver = ["policy" if i < TAKE else "human" for i in range(N)]

vec = lambda a: pa.array([row.tolist() for row in a], type=pa.list_(pa.float32(), D))
table = pa.table(
    {
        "frame_index": pa.array(range(N), type=pa.int64()),
        "timestamp": pa.array(t.tolist(), type=pa.float64()),
        "observation.state": vec(state),
        "action": vec(action),
        "policy_action": vec(policy),
        "intervention": pa.array([d == "human" for d in driver], type=pa.bool_()),
        "driver": pa.array(driver, type=pa.string()),
        "subtask_index": pa.array([min(3, i * 4 // N) for i in range(N)], type=pa.int64()),
    }
)
pq.write_table(table, sys.argv[1])
print(sys.argv[1], table.num_rows, "rows", "state[0][0]=%.4f" % state[0][0], "action[500][0]=%.4f policy[500][0]=%.4f" % (action[500][0], policy[500][0]))
