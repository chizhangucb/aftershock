from __future__ import annotations

import argparse
import os
import signal
import sys
from datetime import datetime
from pathlib import Path

from aftershock.client import ENV_KEY, ENV_URL, NotFound, Unauthorized
from aftershock.errors import AftershockError

from . import __version__, machine as machines
from .backends import Settings
from .protocol import JobClient

ENV_HOME = "AFTERSHOCK_HOME"


def _home() -> Path:
    return Path(os.environ.get(ENV_HOME, "~/.aftershock")).expanduser()


def _settings(args: argparse.Namespace) -> Settings:
    return Settings(
        home=_home(),
        lerobot_train=args.lerobot_train,
        openpi_dir=Path(args.openpi_dir).expanduser() if args.openpi_dir else None,
        openpi_config=args.openpi_config,
        openpi_repo_id=args.openpi_repo_id,
        openpi_framework=args.openpi_framework,
        val_frames=getattr(args, "val_frames", 16),
        hf_home=os.environ.get("HF_HOME"),
    )


def _client(args: argparse.Namespace) -> JobClient:
    url, key = args.url or os.environ.get(ENV_URL), os.environ.get(ENV_KEY)
    if not url or not key:
        raise AftershockError(f"Set {ENV_URL} and {ENV_KEY} (make a key on My account), or pass --url.")
    return JobClient(url, key)


def _say(line: str) -> None:
    print(f"{datetime.now().strftime('%H:%M:%S')} {line}", flush=True)


def _backend_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--url", help=f"the AfterShock address (default: ${ENV_URL})")
    parser.add_argument("--lerobot-train", help="path of lerobot-train (default: next to this Python, then PATH)")
    parser.add_argument("--openpi-dir", help="your openpi checkout, for pi0.5 jobs")
    parser.add_argument("--openpi-config", help="the name of the TrainConfig in that checkout to train with")
    parser.add_argument("--openpi-repo-id", help="the LeRobot repo_id that TrainConfig's data config reads")
    parser.add_argument("--openpi-framework", choices=("jax", "pytorch"), default="jax")


def _interrupt(signum, frame) -> None:
    raise KeyboardInterrupt


def cmd_train(args: argparse.Namespace) -> int:
    from .train import serve

    # A terminate is handled like Ctrl-C: the job in hand is failed with a reason before the process ends.
    signal.signal(signal.SIGTERM, _interrupt)
    client = _client(args)
    try:
        return serve(
            client, _settings(args), name=args.name or machines.detect().host, once=args.once, poll_s=args.poll, log=_say
        )
    except KeyboardInterrupt:
        _say("Stopped.")
        return 130
    finally:
        client.close()


def cmd_doctor(args: argparse.Namespace) -> int:
    from .train import available_backends

    machine = machines.detect()
    print(f"aftershock-runner {__version__} on {machine.host}")
    if machine.gpus:
        for gpu in machine.gpus:
            print(f"GPU: {gpu.name}, {gpu.memory_free_gb:g} GB free of {gpu.memory_total_gb:g} GB")
    else:
        print("GPU: none found (nvidia-smi is missing or lists no GPU). SmolVLA can train on the CPU, slowly.")
    try:
        with open("/proc/meminfo") as f:
            meminfo = dict(line.split(":", 1) for line in f)
        print(f"Free memory: {int(meminfo['MemAvailable'].split()[0]) / 1048576:.1f} GB")
    except (OSError, KeyError, ValueError):
        print("Free memory: unknown on this system")
    for name, missing in available_backends(_settings(args)).items():
        print(f"Backend {name}: {'found' if missing is None else 'not usable. ' + missing}")
    url, key = args.url or os.environ.get(ENV_URL), os.environ.get(ENV_KEY)
    if not url or not key:
        print(f"Server: not checked. Set {ENV_URL} and {ENV_KEY} to check it.")
        return 0
    client = JobClient(url, key, timeout=10.0)
    try:
        # A read that changes nothing. "No such station" still proves the server is up and takes the key.
        client.station("aftershock-runner-doctor")
        print(f"Server: {url} is reachable and accepts the key.")
    except NotFound:
        print(f"Server: {url} is reachable and accepts the key.")
    except Unauthorized as err:
        print(f"Server: {err}")
        return 1
    except AftershockError as err:
        print(f"Server: not reachable. {err}")
        return 1
    finally:
        client.close()
    return 0


def cmd_drive(args: argparse.Namespace) -> int:
    from .drive.main import run

    return run(args, _say)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="aftershock-runner", description="Train and drive for AfterShock, on your own machine.")
    parser.add_argument("--version", action="version", version=__version__)
    commands = parser.add_subparsers(dest="command", required=True)

    train = commands.add_parser("train", help="poll AfterShock for training jobs and run them here")
    _backend_flags(train)
    train.add_argument("--name", help="how this runner is named in AfterShock (default: the host name)")
    train.add_argument("--once", action="store_true", help="run one job, then exit (0 when it ended done)")
    train.add_argument("--poll", type=float, default=5.0, help="seconds between claims when no job waits")
    train.add_argument("--val-frames", type=int, default=16, help="held-out frames the validation number is computed on")
    train.set_defaults(run=cmd_train)

    doctor = commands.add_parser("doctor", help="print GPUs, free memory, backends found and whether the server answers")
    _backend_flags(doctor)
    doctor.set_defaults(run=cmd_doctor)

    drive = commands.add_parser("drive", help="serve the control and video endpoints the Run screen talks to")
    drive.add_argument("--origin", required=True, help="the AfterShock address the Run screen is open at, for example https://aftershock.example")
    drive.add_argument("--station", required=True, help="the station the episodes are recorded for")
    drive.add_argument("--port", type=int, default=8642)
    drive.add_argument("--replay", metavar="DATASET_DIR", help="no hardware: play a LeRobot dataset directory as the robot. Marked REPLAY everywhere.")
    drive.add_argument(
        "--replay-camera", action="append", default=[], metavar="RECORDED=STATION",
        help="with --replay: record a camera of the dataset under the name the station has for it, for example up=top (repeatable)",
    )
    drive.add_argument("--robot-port", help="serial port of the SO-101 follower arm")
    drive.add_argument("--leader-port", help="serial port of the SO-101 leader arm")
    drive.add_argument("--robot-id", default="follower", help="calibration id of the follower")
    drive.add_argument("--leader-id", default="leader", help="calibration id of the leader")
    drive.add_argument("--camera", action="append", default=[], metavar="NAME=INDEX", help="an OpenCV camera, for example top=0 (repeatable)")
    drive.add_argument("--checkpoint", action="append", default=[], metavar="MODEL=DIR", help="a policy checkpoint the Run screen can start by model name (repeatable)")
    drive.add_argument(
        "--plan", action="append", default=[], metavar="PLANNER=FILE",
        help="a scripted subtask plan (JSON) that runs started with this planner name follow. A stand-in for a planner; no planner runs (repeatable)",
    )
    drive.add_argument("--fps", type=int, default=30)
    drive.add_argument("--jump-threshold-deg", type=float, default=10.0)
    drive.add_argument("--root", help="where episodes are recorded (default: the logger's own under ~/.aftershock)")
    drive.add_argument("--token", help="use this session token instead of a fresh random one")
    drive.set_defaults(run=cmd_drive)

    args = parser.parse_args(argv)
    try:
        sys.exit(args.run(args))
    except AftershockError as err:
        print(f"aftershock-runner: {err}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
