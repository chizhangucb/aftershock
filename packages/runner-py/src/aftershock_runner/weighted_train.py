"""lerobot-train with per-frame loss weights read from the dataset's `sample_weight` column.

lerobot 0.7.0 trains with per-sample weights (TrainPipelineConfig.sample_weighting) but only ships
weighters for RA-BC and "uniform". This entry point swaps the weighter factory for one that reads the
column the runner wrote, then hands over to lerobot's own main(). Run it with the flags of lerobot-train
plus --sample_weighting.type=uniform, which is what turns the weighted loss on.
"""

from __future__ import annotations

from pathlib import Path


def load_weights(dataset_root: str):
    """A tensor of weights indexed by the dataset's global frame index."""
    import pyarrow.parquet as pq
    import torch

    files = sorted(Path(dataset_root).glob("data/chunk-*/file-*.parquet"))
    index: list[int] = []
    weight: list[float] = []
    for f in files:
        table = pq.read_table(f, columns=["index", "sample_weight"])
        index.extend(table["index"].to_pylist())
        weight.extend(w[0] if isinstance(w, list) else w for w in table["sample_weight"].to_pylist())
    out = torch.ones(max(index) + 1, dtype=torch.float32)
    out[torch.tensor(index)] = torch.tensor(weight, dtype=torch.float32)
    return out


def make_column_weighter(config, policy, device, dataset_root=None, dataset_repo_id=None):
    from lerobot.utils.sample_weighting import SampleWeighter

    weights = load_weights(dataset_root).to(device)

    class ColumnWeighter(SampleWeighter):
        def compute_batch_weights(self, batch: dict):
            picked = weights[batch["index"].to(weights.device).long().flatten()]
            # Same convention as lerobot's RA-BC weighter: weights sum to the batch size.
            picked = picked * picked.numel() / picked.sum().clamp_min(1e-6)
            return picked, {"mean_weight": float(picked.mean())}

        def get_stats(self) -> dict:
            return {"type": "sample_weight column", "mean_weight": float(weights.mean())}

    return ColumnWeighter()


def main() -> None:
    import lerobot.utils.sample_weighting as sample_weighting
    from lerobot.scripts import lerobot_train

    sample_weighting.make_sample_weighter = make_column_weighter
    lerobot_train.main()


if __name__ == "__main__":
    main()
