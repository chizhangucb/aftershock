import hashlib
import stat
import sys
from pathlib import Path

import pytest
from conftest import job_body

from aftershock_runner.backends import Progress, Settings, TrainFailed, failure_line, pick, registry
from aftershock_runner.backends import lerobot, openpi
from aftershock_runner.backends.lerobot import LeRobotBackend, rename_map
from aftershock_runner.backends.openpi import OpenpiBackend
from aftershock_runner.machine import Gpu, Machine
from aftershock_runner.protocol import parse_job

FIXTURES = Path(__file__).parent / "fixtures"
CPU = Machine("box", ())
A100 = Machine("box", (Gpu("NVIDIA A100-SXM4-80GB", 80.0, 79.1),))
PI05 = {"name": "pi0.5", "family": "pi05"}


def job(**changes):
    return parse_job(job_body(id="11111111-1111-1111-1111-111111111111", **changes))


def script(path: Path, body: str) -> str:
    """An executable that stands in for a training program."""
    path.write_text(f"#!{sys.executable}\n{body}")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


def test_the_registry_holds_both_backends_by_name():
    assert registry() == {"lerobot": LeRobotBackend, "openpi": OpenpiBackend}


def test_lerobot_metric_line_gives_step_and_loss():
    line = "INFO 2026-11-12 23:16:39 ot_train.py:894 step:1 smpl:4 ep:0 epch:0.00 loss:2.672 grdn:30.600 lr:7.6e-05"
    assert lerobot.parse_line(line, None) == Progress("step:1 smpl:4 ep:0 epch:0.00 loss:2.672 grdn:30.600 lr:7.6e-05", step=1, loss=2.672)


def test_lerobot_rounded_step_is_replaced_by_the_progress_bar_count():
    line = "INFO ot_train.py:894 step:2K smpl:6K ep:12 epch:0.50 loss:0.031 grdn:1.0"
    assert lerobot.parse_line(line, 1550).step == 1550
    assert lerobot.parse_line(line, None).step == 2000


def test_lerobot_progress_bar_is_not_a_log_line():
    assert lerobot.parse_line("Training:  33%|███▎      | 1/3 [00:03<00:07,  3.53s/step]", None) == Progress(
        "Training:  33%|███▎      | 1/3 [00:03<00:07,  3.53s/step]", log=False
    )
    assert lerobot.parse_line("INFO Creating policy", None) == Progress("INFO Creating policy")


def test_lerobot_command_uses_the_flags_proven_on_lerobot_0_7(tmp_path):
    backend = LeRobotBackend(Settings(home=tmp_path), tmp_path / "work", CPU)
    backend.exe = "/venv/bin/lerobot-train"
    renames = {"observation.images.side": "observation.images.camera1"}
    assert backend.command(job(steps=250), Path("/data/train"), renames) == [
        "/venv/bin/lerobot-train",
        "--dataset.repo_id=aftershock/pick-place-r2",
        "--dataset.root=/data/train",
        "--policy.path=lerobot/smolvla_base",
        "--policy.device=cpu",
        "--policy.push_to_hub=false",
        "--batch_size=4",
        "--steps=250",
        "--log_freq=5",
        "--save_freq=250",
        "--num_workers=0",
        f"--output_dir={tmp_path / 'work' / 'output'}",
        "--job_name=pick-place-r2",
        "--trackio.enable=false",
        '--rename_map={"observation.images.side": "observation.images.camera1"}',
    ]


def test_lerobot_command_on_a_gpu_with_a_rescue_weight_goes_through_the_weighted_entry(tmp_path):
    backend = LeRobotBackend(Settings(home=tmp_path), tmp_path / "work", A100)
    options = {"trim_before_takeover_s": 0, "rescue_weight": 3, "include_recovery": True, "drop_intervention": False}
    command = backend.command(job(data={"pack_ids": [], "demo_dataset_ids": [], "options": options}), Path("/data/train"))
    assert command[:3] == [sys.executable, "-m", "aftershock_runner.weighted_train"]
    assert "--policy.device=cuda" in command
    assert "--num_workers=4" in command
    assert command[-1] == "--sample_weighting.type=uniform"


def test_the_weighted_entry_reads_sample_weight_by_frame_index_and_scales_a_batch_to_its_size(tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq
    import torch

    from aftershock_runner.weighted_train import make_column_weighter

    folder = tmp_path / "data" / "chunk-000"
    folder.mkdir(parents=True)
    pq.write_table(
        pa.table({"index": [0, 1, 2, 3], "sample_weight": [[1.0], [1.0], [3.0], [3.0]]}), folder / "file-000.parquet"
    )

    weighter = make_column_weighter(None, None, torch.device("cpu"), dataset_root=str(tmp_path))
    weights, stats = weighter.compute_batch_weights({"index": torch.tensor([0, 3])})

    assert weights.tolist() == [0.5, 1.5]
    assert stats == {"mean_weight": 1.0}
    assert weighter.compute_batch_weights({"index": torch.tensor([2, 3])})[0].tolist() == [1.0, 1.0]


def test_cameras_the_base_model_does_not_know_are_mapped_onto_its_free_inputs():
    expected = ["observation.images.camera1", "observation.images.camera2", "observation.images.camera3"]
    assert rename_map(["observation.images.up", "observation.images.side"], expected) == {
        "observation.images.side": "observation.images.camera1",
        "observation.images.up": "observation.images.camera2",
    }
    assert rename_map(["observation.images.camera2"], expected) == {}
    assert rename_map(["observation.images.up"], []) == {}
    assert rename_map(["observation.images.camera1", "observation.images.wrist"], expected) == {
        "observation.images.wrist": "observation.images.camera2"
    }


def test_estimates_say_their_source(tmp_path):
    smolvla = LeRobotBackend(Settings(home=tmp_path), tmp_path, CPU)
    assert smolvla.estimate(job(steps=250, batch_size=4), CPU).sentence() == (
        "Estimate: about 13 minutes of training. Source: measured on a 4-core CPU with lerobot 0.7.0."
    )
    assert smolvla.estimate(job(), A100).sentence() == (
        "Estimate: about 10 to 16 GB of GPU memory. Source: LeRobot hardware guide (SmolVLA about 10 to 16 GB)."
    )
    assert smolvla.estimate(job(steps=3, batch_size=4), CPU).sentence() == (
        "Estimate: about 1 minute of training. Source: measured on a 4-core CPU with lerobot 0.7.0."
    )
    pi05 = OpenpiBackend(Settings(home=tmp_path), tmp_path, A100)
    assert pi05.estimate(job(base=PI05, method="full"), A100).sentence() == "Estimate: over 70 GB of GPU memory. Source: openpi README memory table."
    assert pi05.estimate(job(base=PI05, method="lora"), A100).sentence() == "Estimate: about 24 to 40 GB of GPU memory. Source: openpi README memory table."


def test_lerobot_supports_smolvla_in_full_only(tmp_path):
    backend = LeRobotBackend(Settings(home=tmp_path, lerobot_train=script(tmp_path / "lerobot-train", "pass")), tmp_path, CPU)
    assert backend.supports(job()) is None
    assert backend.supports(job(base=PI05)) == "pi0.5 trains with openpi, not with lerobot-train."
    assert backend.supports(job(method="lora")) == "This runner trains SmolVLA in full only. LoRA through lerobot-train is not wired up."
    assert backend.supports(job(base={"name": "Mine", "family": "other"})) == 'The base model "Mine" has no Hub path, so lerobot-train cannot load it.'


def test_lerobot_missing_program_is_said_in_words(tmp_path):
    backend = LeRobotBackend(Settings(home=tmp_path, lerobot_train=str(tmp_path / "nowhere")), tmp_path, CPU)
    assert backend.supports(job()) == "lerobot-train was not found. Install it with: pip install 'aftershock-runner[smolvla]'."


def test_lerobot_train_beside_this_python_without_the_smolvla_extras_is_said_in_words(tmp_path, monkeypatch):
    beside = Path(sys.executable).parent / "lerobot-train"
    monkeypatch.setattr(lerobot, "find_lerobot_train", lambda configured: str(beside))
    monkeypatch.setattr(lerobot.importlib.util, "find_spec", lambda name: None)
    assert LeRobotBackend.available(Settings(home=tmp_path)) == (
        "lerobot-train is installed without the SmolVLA extras. Install them with: pip install 'aftershock-runner[smolvla]'."
    )


def test_lerobot_run_reads_real_output_and_finds_the_checkpoint(tmp_path):
    fake = script(tmp_path / "lerobot-train", f"""
import sys, pathlib
out = pathlib.Path(next(a for a in sys.argv if a.startswith("--output_dir=")).split("=", 1)[1])
sys.stdout.write(open({str(FIXTURES / 'lerobot_train.txt')!r}).read().replace("\\n", "\\r"))
model = out / "checkpoints" / "000003" / "pretrained_model"
model.mkdir(parents=True)
(model / "model.safetensors").write_bytes(b"weights!")
(model / "config.json").write_text("{{}}")
(out / "checkpoints" / "last").symlink_to(out / "checkpoints" / "000003")
""")
    backend = LeRobotBackend(Settings(home=tmp_path, lerobot_train=fake), tmp_path / "work", CPU)
    backend._command = backend.command(job(steps=3), tmp_path / "data")

    seen = list(backend.run(job(steps=3)))

    assert [(p.step, p.loss) for p in seen if p.step is not None] == [(1, 2.672), (2, 11.16), (3, 7.788)]
    assert seen[0].line.startswith("$ " + fake) and seen[0].announce
    assert "INFO 2026-11-12 23:16:44 t_train.py:1026 End of training" in [p.line for p in seen if p.log]
    checkpoint = backend.checkpoint()
    assert checkpoint.uri == str(tmp_path / "work" / "output" / "checkpoints" / "000003" / "pretrained_model")
    assert checkpoint.size_bytes == 10
    assert checkpoint.sha256 == hashlib.sha256(b"weights!").hexdigest()


def test_a_training_program_that_crashes_is_reported_with_its_error_line(tmp_path):
    fake = script(tmp_path / "lerobot-train", """
import sys
print("INFO Creating policy")
print("Traceback (most recent call last):")
print('  File "x.py", line 1, in <module>')
print("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB.")
print("  some trailing hint")
sys.exit(1)
""")
    backend = LeRobotBackend(Settings(home=tmp_path, lerobot_train=fake), tmp_path / "work", CPU)
    backend._command = [fake]

    with pytest.raises(TrainFailed) as failure:
        list(backend.run(job()))

    assert str(failure.value) == "lerobot-train stopped with exit code 1. torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB."


def test_lerobot_checkpoint_missing_after_training_is_a_failure(tmp_path):
    backend = LeRobotBackend(Settings(home=tmp_path), tmp_path / "work", CPU)
    with pytest.raises(TrainFailed, match="without writing a checkpoint"):
        backend.checkpoint()


def test_failure_line_prefers_the_named_error():
    assert failure_line(["a", "ValueError: bad", "hint"]) == "ValueError: bad"
    assert failure_line(["a", "b"]) == "b"
    assert failure_line([]) == "It printed nothing."


# ---- openpi: never run; these tests check command construction and parsing only ----


def openpi_settings(tmp_path, **changes) -> Settings:
    checkout = tmp_path / "openpi"
    (checkout / "scripts").mkdir(parents=True, exist_ok=True)
    (checkout / "scripts" / "train.py").write_text("")
    base = dict(home=tmp_path, openpi_dir=checkout, openpi_config="pi05_so101", openpi_repo_id="lab/so101_pick", uv=sys.executable)
    return Settings(**{**base, **changes})


def test_openpi_commands_are_the_documented_ones_for_jax(tmp_path):
    backend = OpenpiBackend(openpi_settings(tmp_path, uv="uv"), tmp_path / "work", A100)
    backend.prepare(job(base=PI05, steps=300, batch_size=32), tmp_path / "data")
    assert backend.norm_stats_command() == ["uv", "run", "scripts/compute_norm_stats.py", "--config-name", "pi05_so101"]
    assert backend.train_command(job(base=PI05, steps=300, batch_size=32)) == [
        "uv", "run", "scripts/train.py", "pi05_so101", "--exp-name=pick-place-r2", "--overwrite",
        "--num-train-steps=300", "--batch-size=32",
    ]
    assert backend.env() == {"HF_LEROBOT_HOME": str(tmp_path / "work" / "lerobot_home"), "XLA_PYTHON_CLIENT_MEM_FRACTION": "0.9"}
    assert (tmp_path / "work" / "lerobot_home" / "lab" / "so101_pick").resolve() == (tmp_path / "data").resolve()


def test_openpi_commands_for_pytorch(tmp_path):
    backend = OpenpiBackend(openpi_settings(tmp_path, uv="uv", openpi_framework="pytorch"), tmp_path / "work", A100)
    backend.prepare(job(base=PI05, steps=300, batch_size=32), tmp_path / "data")
    assert backend.train_command(job(base=PI05, steps=300, batch_size=32)) == [
        "uv", "run", "scripts/train_pytorch.py", "pi05_so101", "--exp_name", "pick-place-r2", "--save_interval", "300",
        "--num_train_steps", "300", "--batch_size", "32",
    ]
    assert backend.env() == {"HF_LEROBOT_HOME": str(tmp_path / "work" / "lerobot_home")}


def steps_of(name):
    lines = (FIXTURES / name).read_text().splitlines()
    return [(p.step, p.loss) for p in map(openpi.parse_line, lines) if p.step is not None]


def test_openpi_step_lines_are_parsed_for_both_training_scripts():
    assert steps_of("openpi_jax_train.txt") == [(0, 0.4127), (100, 0.0831), (200, 0.0417)]
    assert steps_of("openpi_pytorch_train.txt") == [(100, 0.0912), (200, 0.0455)]
    assert openpi.parse_line("100%|██████████| 300/300 [06:31<00:00,  1.30s/it]").log is False


def test_openpi_says_what_is_missing(tmp_path):
    pi05 = job(base=PI05)
    assert OpenpiBackend(Settings(home=tmp_path), tmp_path, A100).supports(pi05) == (
        "openpi was not found. Start the runner with --openpi-dir pointing at your openpi checkout."
    )
    assert OpenpiBackend(openpi_settings(tmp_path, openpi_config=None), tmp_path, A100).supports(pi05).startswith("openpi needs a training config.")
    assert OpenpiBackend(openpi_settings(tmp_path), tmp_path, CPU).supports(pi05) == "pi0.5 needs a GPU and this machine has none."
    assert OpenpiBackend(openpi_settings(tmp_path), tmp_path, A100).supports(pi05) is None
    assert OpenpiBackend(openpi_settings(tmp_path), tmp_path, A100).supports(job()) == "openpi trains pi0.5 only."


def test_openpi_run_drives_both_steps_and_picks_the_last_checkpoint(tmp_path):
    settings = openpi_settings(tmp_path)
    fake_uv = script(tmp_path / "uv", f"""
import sys, pathlib
if "scripts/compute_norm_stats.py" in sys.argv:
    print("Writing stats to: assets/pi05_so101/lab/so101_pick")
else:
    print(open({str(FIXTURES / 'openpi_jax_train.txt')!r}).read())
    for step in ("100", "200", "299"):
        folder = pathlib.Path("checkpoints/pi05_so101/pick-place-r2") / step
        folder.mkdir(parents=True)
        (folder / "params").write_bytes(b"12345")
""")
    backend = OpenpiBackend(openpi_settings(tmp_path, uv=fake_uv), tmp_path / "work", A100)
    pi05 = job(base=PI05, steps=300)
    backend.prepare(pi05, tmp_path / "data")

    seen = list(backend.run(pi05))

    commands = [p.line for p in seen if p.line.startswith("$ ")]
    assert commands == [
        f"$ {fake_uv} run scripts/compute_norm_stats.py --config-name pi05_so101",
        f"$ {fake_uv} run scripts/train.py pi05_so101 --exp-name=pick-place-r2 --overwrite --num-train-steps=300 --batch-size=4",
    ]
    assert [(p.step, p.loss) for p in seen if p.step is not None] == [(0, 0.4127), (100, 0.0831), (200, 0.0417)]
    checkpoint = backend.checkpoint()
    assert checkpoint.uri == str(settings.openpi_dir / "checkpoints" / "pi05_so101" / "pick-place-r2" / "299")
    assert (checkpoint.size_bytes, checkpoint.sha256) == (5, None)


def test_pick_takes_the_first_backend_that_supports_the_job_or_gives_every_reason(tmp_path):
    lerobot_backend = LeRobotBackend(Settings(home=tmp_path, lerobot_train=str(tmp_path / "nowhere")), tmp_path, CPU)
    openpi_backend = OpenpiBackend(Settings(home=tmp_path), tmp_path, CPU)
    chosen, reason = pick(job(base=PI05), [lerobot_backend, openpi_backend])
    assert chosen is None
    assert reason == (
        "pi0.5 trains with openpi, not with lerobot-train. "
        "openpi was not found. Start the runner with --openpi-dir pointing at your openpi checkout."
    )
    ready = OpenpiBackend(openpi_settings(tmp_path), tmp_path, A100)
    assert pick(job(base=PI05), [lerobot_backend, ready]) == (ready, "")
