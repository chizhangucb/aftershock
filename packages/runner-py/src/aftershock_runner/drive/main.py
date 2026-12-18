"""`aftershock-runner drive`: put a robot, or a replay that says it is one, behind the local endpoints."""

from __future__ import annotations

import argparse
import secrets
import signal
import threading
from typing import Callable

from aftershock.errors import AftershockError

from .control import Controller
from .plan import load_plan
from .recorder import LoggerRecorder
from .robot import Policy, ReplayRobot, Robot
from .server import ControlLoop, DriveServer


def _pairs(items: list[str], what: str) -> dict[str, str]:
    out = {}
    for item in items:
        name, sep, value = item.partition("=")
        if not sep or not name or not value:
            raise AftershockError(f'{what} must look like NAME=VALUE, got "{item}".')
        out[name] = value
    return out


def build(args: argparse.Namespace) -> tuple[Robot, dict[str, Policy]]:
    if args.replay:
        return ReplayRobot(args.replay, camera_names=_pairs(args.replay_camera, "--replay-camera")), {}
    if not args.robot_port or not args.leader_port:
        raise AftershockError("Give --replay <LeRobot dataset dir>, or --robot-port and --leader-port for an SO-101 pair.")
    from .lerobot_robot import CheckpointPolicy, connect_so101

    cameras = {name: int(index) for name, index in _pairs(args.camera, "--camera").items()}
    if not cameras:
        raise AftershockError("Give at least one camera, for example --camera top=0.")
    robot = connect_so101(args.robot_port, args.leader_port, args.robot_id, args.leader_id, cameras, args.fps)
    policies = {name: CheckpointPolicy(name, path) for name, path in _pairs(args.checkpoint, "--checkpoint").items()}
    return robot, policies


def _interrupt(signum, frame) -> None:
    raise KeyboardInterrupt


def run(args: argparse.Namespace, say: Callable[[str], None]) -> int:
    # Both ways of stopping must reach the cleanup below, which saves an open episode. A shell that starts the
    # runner in the background leaves SIGINT ignored, so it is set here too.
    signal.signal(signal.SIGTERM, _interrupt)
    signal.signal(signal.SIGINT, _interrupt)
    robot, policies = build(args)
    robot.connect()
    recorder = LoggerRecorder(args.station, robot.fps, robot.robot_type, root=args.root)
    plans = {planner: load_plan(path) for planner, path in _pairs(args.plan, "--plan").items()}
    controller = Controller(robot, recorder, policies=policies, plans=plans, jump_threshold_deg=args.jump_threshold_deg)
    token = args.token or secrets.token_urlsafe(24)
    server = DriveServer(controller, token=token, origin=args.origin, station=args.station, port=args.port)
    loop = ControlLoop(controller, robot.fps, on_error=say).start()
    server.start()
    if robot.replay_label:
        say(robot.replay_label)
    else:
        say(f"Driving a {robot.robot_type}. The lerobot hardware adapter has not been tested on a robot by its authors.")
    for planner in plans:
        say(f'Runs started with the planner "{planner}" follow a scripted subtask plan. No planner runs here.')
    say(f"Station: {server.station}. Only the Run screen of {server.station} can drive this arm.")
    say(f"Runner address: {server.url}")
    say(f"Session token:  {token}")
    say(f'Paste both into the Run screen: press "Runner: not connected" on the video. Calls are accepted from {server.origin} only.')
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        say("Stopping.")
    finally:
        server.stop()
        loop.stop()
        recorder.close()
        robot.close()
    return 0
