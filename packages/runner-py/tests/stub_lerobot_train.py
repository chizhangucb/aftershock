#!/usr/bin/env python3
"""A STUB for lerobot-train, for the live contract test. It trains nothing.

It takes the flags the runner passes, prints lines in lerobot-train's format (copied from fixtures/lerobot_train.txt)
and writes a checkpoint directory in lerobot-train's layout holding a few bytes that are not a model.
"""

import sys
import time
from pathlib import Path

flags = dict(arg[2:].split("=", 1) for arg in sys.argv[1:] if arg.startswith("--") and "=" in arg)
steps, out = int(flags["steps"]), Path(flags["output_dir"])
if not (Path(flags["dataset.root"]) / "meta" / "info.json").is_file():
    sys.exit(f"stub lerobot-train: no dataset at {flags['dataset.root']}")

print("INFO 2026-11-12 23:16:35 ot_train.py:848 Start offline training on a fixed dataset, with effective batch size: " + flags["batch_size"], flush=True)
for step in range(1, steps + 1):
    time.sleep(0.05)
    print(
        f"INFO 2026-11-12 23:16:39 ot_train.py:894 step:{step} smpl:{step * int(flags['batch_size'])} ep:0 epch:0.00 "
        f"loss:{1 / step:.3f} grdn:30.600 lr:7.6e-05 data_s:0.157 prep_s:0.020 updt_s:3.346 step_s:3.525",
        flush=True,
    )
model = out / "checkpoints" / f"{steps:06d}" / "pretrained_model"
model.mkdir(parents=True)
(model / "model.safetensors").write_bytes(b"stub weights, not a model\n")
(model / "config.json").write_text("{}")
(out / "checkpoints" / "last").symlink_to(f"{steps:06d}")
print("INFO 2026-11-12 23:16:44 t_train.py:1026 End of training", flush=True)
