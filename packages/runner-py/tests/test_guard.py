from conftest import job_body

from aftershock_runner import guard
from aftershock_runner.machine import Gpu, Machine, parse_nvidia_smi
from aftershock_runner.protocol import parse_job

NO_GPU = Machine("box", ())
RTX_4090 = Machine("box", (Gpu("NVIDIA GeForce RTX 4090", 24.0, 23.7),))
A100 = Machine("box", (Gpu("NVIDIA A100-SXM4-80GB", 80.0, 79.1),))
PI05 = {"name": "pi0.5", "family": "pi05"}


def job(**changes):
    return parse_job(job_body(**changes))


def test_full_pi05_below_70_gb_is_refused_in_the_contract_words():
    verdict = guard.check(job(base=PI05, method="full"), RTX_4090)
    assert verdict.refusal == (
        "A full fine-tune of pi0.5 needs over 70 GB of free GPU memory. "
        "This machine has 23 GB free. Use LoRA, or a larger GPU."
    )


def test_full_pi05_without_a_gpu_reports_zero_free():
    verdict = guard.check(job(base=PI05, method="full"), NO_GPU)
    assert verdict.refusal == (
        "A full fine-tune of pi0.5 needs over 70 GB of free GPU memory. "
        "This machine has 0 GB free. Use LoRA, or a larger GPU."
    )


def test_full_pi05_with_79_gb_free_is_allowed():
    assert guard.check(job(base=PI05, method="full"), A100) == guard.Verdict()


def test_free_memory_is_the_emptiest_single_gpu_not_the_sum():
    two = Machine("box", (Gpu("a", 48.0, 40.0), Gpu("b", 48.0, 45.5)))
    assert "This machine has 45 GB free." in guard.check(job(base=PI05, method="full"), two).refusal


def test_lora_pi05_on_the_pytorch_path_is_refused_in_the_contract_words():
    verdict = guard.check(job(base=PI05, method="lora"), A100, openpi_framework="pytorch")
    assert verdict.refusal == "LoRA for pi0.5 is JAX only in openpi."


def test_lora_pi05_on_the_jax_path_is_allowed():
    assert guard.check(job(base=PI05, method="lora"), RTX_4090, openpi_framework="jax").refusal is None


def test_smolvla_without_a_gpu_is_allowed_with_a_warning():
    verdict = guard.check(job(), NO_GPU)
    assert verdict.refusal is None
    assert verdict.warnings == ("This machine has no GPU. SmolVLA will train on the CPU, which is slow.",)


def test_smolvla_with_a_gpu_has_no_warning():
    assert guard.check(job(), RTX_4090) == guard.Verdict()


def test_nvidia_smi_output_becomes_gpus_in_gb():
    text = "NVIDIA A100-SXM4-80GB, 81920, 81037\nNVIDIA GeForce RTX 4090, 24564, 512\n"
    assert parse_nvidia_smi(text) == (
        Gpu("NVIDIA A100-SXM4-80GB", 80.0, 79.1),
        Gpu("NVIDIA GeForce RTX 4090", 24.0, 0.5),
    )
