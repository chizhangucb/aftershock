`openpi_jax_train.txt` and `openpi_pytorch_train.txt` are not recordings of an openpi run. openpi has never
been run by the authors of this package: it needs a GPU with about 24 GB of memory or more. The lines were
written by hand from the log statements in openpi's `scripts/train.py` (`pbar.write(f"Step {step}: {info_str}")`
with `info_str` as `k=v` pairs to four decimals) and `scripts/train_pytorch.py`
(`step={global_step} loss={avg_loss:.4f} lr={avg_lr:.2e} grad_norm={avg_grad_norm:.2f} time={elapsed:.1f}s`,
`Saved checkpoint at step {global_step} -> {final_ckpt_dir}`), as read on Nov 13 2026. The numbers are made up.

`lerobot_train.txt` holds lines copied from a real `lerobot-train` run of lerobot 0.7.0 on CPU (3 steps, batch 4).
