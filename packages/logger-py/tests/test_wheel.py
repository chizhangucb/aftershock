"""Build the wheel, install it into a clean virtual environment, run the Station screen sample against a fake robot."""

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from contract_double import API_KEY

PACKAGE = Path(__file__).resolve().parents[1]
SPEC = PACKAGE.parents[1] / "docs" / "SPEC.md"

# The code block of the Station screen's Watch setup popover (docs/SPEC.md A.2), character for character.
SAMPLE_SETUP = 'from aftershock import Logger\nlog = Logger(station="so101-01")\n'
SAMPLE_STEP = (
    "# once per control step\n"
    "log.frame(obs, sent_action,\n"
    '          driver="policy",  # or "human"\n'
    "          policy_action=a_policy)\n"
)
SAMPLE_END = 'log.end(outcome="success")\n'

FAKE_ROBOT = '''
import sys, time
import numpy as np

class FakeRobot:
    """Six joints that follow the commanded action and two cameras that show a moving bar."""
    def __init__(self):
        self.joints = np.zeros(6, dtype=np.float32)
        self.step = 0
    def observe(self):
        image = np.zeros((48, 64, 3), dtype=np.uint8)
        image[:, (self.step * 2) % 64] = 255
        return {"observation.state": self.joints.copy(), "observation.images.top": image, "observation.images.wrist": image[::-1].copy()}
    def act(self, action):
        self.joints = np.asarray(action, dtype=np.float32)
        self.step += 1

robot = FakeRobot()
exec(sys.argv[1])
for _ in range(45):
    tick = time.monotonic()
    obs = robot.observe()
    a_policy = obs["observation.state"] + 0.01
    sent_action = a_policy
    exec(sys.argv[2])
    robot.act(sent_action)
    time.sleep(max(0.0, 1 / 30 - (time.monotonic() - tick)))
exec(sys.argv[3])
'''


def run(*cmd, **kwargs):
    return subprocess.run([str(c) for c in cmd], check=True, capture_output=True, text=True, **kwargs)


@pytest.fixture(scope="module")
def installed(tmp_path_factory):
    """Path of a python that has aftershock-logger installed from the wheel and nothing from this checkout."""
    given = os.environ.get("AFTERSHOCK_WHEEL_PYTHON")
    if given:
        return Path(given)
    if shutil.which("uv") is None:
        pytest.skip("uv is needed to build the wheel")
    work = tmp_path_factory.mktemp("wheel")
    run("uv", "build", "--wheel", "--out-dir", work / "dist", PACKAGE)
    wheels = list((work / "dist").glob("*.whl"))
    assert [w.name for w in wheels] == ["aftershock_logger-0.1.0-py3-none-any.whl"]
    python = work / "venv" / "bin" / "python"
    run("uv", "venv", "--python", f"{sys.version_info.major}.{sys.version_info.minor}", work / "venv")
    run("uv", "pip", "install", "--python", python, "torch", "torchvision", "--index-url", "https://download.pytorch.org/whl/cpu")
    run("uv", "pip", "install", "--python", python, wheels[0])
    return python


@pytest.mark.wheel
def test_the_sample_in_this_file_is_the_one_on_the_station_screen():
    if not SPEC.exists():
        pytest.skip("docs/SPEC.md is not part of this checkout")
    block = "from aftershock import Logger" + SPEC.read_text().split("from aftershock import Logger", 1)[1].split("```", 1)[0]
    lines = [line[5:] if line.startswith("     ") else line for line in block.splitlines()]
    assert "\n".join(lines).rstrip() + "\n" == SAMPLE_SETUP + "\n" + SAMPLE_STEP + SAMPLE_END


@pytest.mark.wheel
def test_the_station_sample_runs_from_the_installed_wheel_and_the_check_turns_green(installed, tmp_path, double):
    # The clean venv may sit inside the package directory, as it does in CI; what must not be imported is the source tree.
    where = Path(run(installed, "-c", "import aftershock; print(aftershock.__file__)", cwd=tmp_path).stdout.strip())
    assert "site-packages" in where.parts and not where.is_relative_to(PACKAGE / "src")

    env = {
        **os.environ,
        "AFTERSHOCK_HOME": str(tmp_path / "home"),
        "AFTERSHOCK_URL": double.url,
        "AFTERSHOCK_API_KEY": API_KEY,
    }
    run(installed, "-c", FAKE_ROBOT, SAMPLE_SETUP, SAMPLE_STEP, SAMPLE_END, cwd=tmp_path, env=env)

    # The script ends right after log.end(...), as the sample does. The upload still has to arrive.
    runs = list(double.runs.values())
    assert [(r["frames"], r["outcome"], r["task"]) for r in runs] == [
        (45, "autonomous_success", "Pick up the tube by the cap and lift it")
    ]
    cli = installed.parent / "aftershock"
    check = subprocess.run([str(cli), "check", "--station", "so101-01"], capture_output=True, text=True, env=env)
    assert check.stdout == "✓ Last episode had every field: cameras, joints, who drove, policy action, outcome.\n"
    assert check.returncode == 0

    load = (
        "from lerobot.datasets.lerobot_dataset import LeRobotDataset; import sys; "
        "ds = LeRobotDataset('aftershock/so101-01', root=sys.argv[1]); "
        "print(ds.num_episodes, ds.num_frames, sorted(k for k in ds.meta.features if k in ('intervention', 'policy_action')))"
    )
    out = run(installed, "-c", load, tmp_path / "home" / "stations" / "so101-01", cwd=tmp_path, env=env).stdout
    assert out.strip().splitlines()[-1] == "1 45 ['intervention', 'policy_action']"
