"""The SDK against the real app: next start, Postgres and the fs file store, started by this test session.

The same lifecycle, resume and refusal scenarios as test_upload.py, with no double anywhere.
"""

import hashlib
import json

import numpy as np
import pytest
from conftest import HUB_REPOS, TASK, hub_fixture, make_obs, record

from aftershock import Logger
from aftershock.bundle import State, list_bundles, sha256_file
from aftershock.cli import main
from aftershock.client import IngestClient
from aftershock.errors import FrameError
from aftershock.export import export_pack
from aftershock.uploader import advance, run_pass

pytestmark = pytest.mark.live

STATION = "so101-01"
GREEN = {
    "ok": True,
    "fields": {"cameras": True, "joints": True, "driver": True, "policy_action": True, "outcome": True},
    "reasons": [],
}


class Crash(BaseException):
    """Stands for the process dying: nothing after it runs, not even error handling."""


def client_for(live, key=None):
    return IngestClient(live["url"], key or live["api_key"], timeout=10.0)


def recorded(tmp_path, model, episodes=1, cameras=("top", "wrist"), **kwargs):
    root = tmp_path / "ds"
    with Logger(station=STATION, task=TASK, root=root, upload=False, model=model) as log:
        for _ in range(episodes):
            record(log, frames=8, cameras=cameras, **kwargs)
    return root / "outbox"


def pack_of(client, model):
    return [p for p in client.packs(STATION) if p["model"] == model]


def test_the_station_sample_needs_only_the_url_and_the_key(tmp_path, live):
    with Logger(station=STATION, root=tmp_path / "ds", model="live sample") as log:
        assert log.task == TASK
        record(log, frames=12, human=range(8, 12))
    bundle = list_bundles(tmp_path / "ds" / "outbox")[0]
    state = bundle.read_state()
    assert (state["state"], state["check"]) == ("ended", GREEN)

    client = client_for(live)
    assert client.station(STATION) == {"name": STATION, "task": TASK, "cameras": ["top", "side", "wrist"]}
    last = client.check(STATION)["last_episode"]
    assert (last["id"], last["status"], last["check"]) == (bundle.id, "complete", GREEN)

    [pack] = pack_of(client, "live sample")
    assert pack["runs"] == [{"id": state["run"]["id"], "index": 0, "outcome": "completed_with_help"}]
    run = client.run(state["run"]["id"])
    assert (run["episode_id"], run["task"], run["fps"], run["frames"], run["outcome"], run["episode_outcome"]) == (
        bundle.id, TASK, 30, 12, "completed_with_help", "success",
    )
    assert run["drive"] == [{"kind": "policy", "start": 0, "end": 8}, {"kind": "correction", "start": 8, "end": 12}]
    assert [s["label"] for s in run["subtask"]] == ["reach", "grasp", "lift", "hold"]

    manifest = bundle.manifest
    files = client.run_files(run["id"])
    assert [(f["name"], f["size"], f["sha256"]) for f in files] == [(f["name"], f["size"], f["sha256"]) for f in manifest["files"]]
    for f in files:
        client.download(f["url"], tmp_path / "back" / f["name"])
        assert sha256_file(tmp_path / "back" / f["name"]) == f["sha256"]


def test_a_crash_between_uploads_resumes_and_sends_each_file_once(tmp_path, live):
    outbox = recorded(tmp_path, "live resume")
    bundle = list_bundles(outbox)[0]

    dying = client_for(live)
    real_put = dying.put
    first = []

    def put_then_die(grant, path, content_type):
        if first:
            raise Crash()
        first.append(grant["name"])
        real_put(grant, path, content_type)

    dying.put = put_then_die
    with pytest.raises(Crash):
        advance(bundle, dying)
    assert bundle.state is State.UPLOADING and first == ["frames.parquet"]

    again = client_for(live)
    grants, puts = [], []
    real_uploads, real_put_again = again.uploads, again.put
    again.uploads = lambda *a: grants.extend(real_uploads(*a)) or grants
    again.put = lambda grant, path, content_type: puts.append(grant["name"]) or real_put_again(grant, path, content_type)
    result = run_pass(outbox, again)

    assert result.ended == [bundle.id]
    assert grants[0] == {"name": "frames.parquet", "stored": True}
    assert puts == ["videos/top.mp4", "videos/wrist.mp4"]
    assert [len(p["runs"]) for p in pack_of(again, "live resume")] == [1]


def test_a_crash_after_the_server_accepted_the_end_does_not_make_a_second_run(tmp_path, live):
    outbox = recorded(tmp_path, "live end twice")
    bundle = list_bundles(outbox)[0]

    dying = client_for(live)
    real_end = dying.end
    answers = []

    def end_then_die(*args):
        answers.append(real_end(*args))
        raise Crash()

    dying.end = end_then_die
    with pytest.raises(Crash):
        advance(bundle, dying)
    assert bundle.state is State.UPLOADING

    again = client_for(live)
    puts = []
    again.put = lambda grant, *a: puts.append(grant["name"])
    run_pass(outbox, again)

    assert bundle.state is State.ENDED and puts == []
    assert bundle.read_state()["run"] == answers[0]["run"]
    assert [len(p["runs"]) for p in pack_of(again, "live end twice")] == [1]


def test_replaying_a_finished_episode_from_scratch_changes_nothing_on_the_server(tmp_path, live):
    outbox = recorded(tmp_path, "live replay")
    bundle = list_bundles(outbox)[0]
    episode, manifest = bundle.episode, bundle.manifest
    client = client_for(live)
    run_pass(outbox, client)
    run = bundle.read_state()["run"]

    assert client.start(episode["start"]) == {"episode_id": bundle.id, "status": "complete"}
    files = [{**f, "content_type": "video/mp4" if f["name"].endswith(".mp4") else "application/vnd.apache.parquet"} for f in manifest["files"]]
    assert client.uploads(bundle.id, files) == [{"name": f["name"], "stored": True} for f in files]
    assert client.end(bundle.id, episode["outcome"], manifest)["run"] == run
    assert [len(p["runs"]) for p in pack_of(client, "live replay")] == [1]


def test_three_episodes_recorded_offline_arrive_in_order_when_the_server_is_reachable(tmp_path, live):
    outbox = recorded(tmp_path, "live offline", episodes=3)
    assert [b.state for b in list_bundles(outbox)] == [State.PENDING] * 3
    client = client_for(live)
    assert len(run_pass(outbox, client).ended) == 3
    [pack] = pack_of(client, "live offline")
    assert [r["index"] for r in pack["runs"]] == [0, 1, 2]


def test_a_camera_the_station_does_not_have_is_refused_with_the_servers_sentence(tmp_path, live):
    outbox = recorded(tmp_path, "live refused", cameras=("top", "front"))
    bundle = list_bundles(outbox)[0]

    result = run_pass(outbox, client_for(live))

    assert result.refused == [bundle.id] and result.done
    state = bundle.read_state()
    assert (state["state"], state["status"]) == ("refused", 422)
    assert state["reasons"] == ['The station has no camera named "front". It has: top, side, wrist.']
    assert (bundle.path / "frames.parquet").exists()
    assert pack_of(client_for(live), "live refused") == []


def test_an_unknown_station_is_refused_with_its_name(tmp_path, live):
    root = tmp_path / "ds"
    with Logger(station="so101-99", task=TASK, root=root, upload=False) as log:
        record(log, frames=8)
    run_pass(root / "outbox", client_for(live))
    assert list_bundles(root / "outbox")[0].read_state()["reasons"] == ['The server does not know a station named "so101-99".']
    with pytest.raises(FrameError, match='does not know a station named "so101-99"'):
        Logger(station="so101-99", root=tmp_path / "other")


def test_a_file_changed_after_the_manifest_is_refused_by_the_store(tmp_path, live):
    outbox = recorded(tmp_path, "live damaged")
    bundle = list_bundles(outbox)[0]
    size = (bundle.path / "videos" / "top.mp4").stat().st_size
    with (bundle.path / "videos" / "top.mp4").open("ab") as f:
        f.write(b"extra")
    client = client_for(live)

    result = run_pass(outbox, client)

    assert result.refused == [bundle.id]
    assert bundle.read_state()["reasons"] == [
        f'The file "videos/top.mp4" was not stored. The upload is longer than the {size} bytes this URL was signed for.'
    ]
    assert pack_of(client, "live damaged") == []


def test_an_end_that_lists_a_file_the_store_does_not_hold_is_refused_and_the_check_says_why(tmp_path, live):
    outbox = recorded(tmp_path, "live missing file")
    bundle = list_bundles(outbox)[0]
    client = client_for(live)
    client.put = lambda grant, *a: None

    run_pass(outbox, client)

    reasons = [f'The file "{name}" is not stored, or its size or hash differs from the manifest.' for name in ("frames.parquet", "videos/top.mp4", "videos/wrist.mp4")]
    assert bundle.read_state()["reasons"] == reasons
    last = client.check(STATION)["last_episode"]
    assert (last["id"], last["status"], last["ended_at"], last["check"]["ok"], last["check"]["reasons"]) == (bundle.id, "open", None, False, reasons)


def test_a_wrong_api_key_leaves_the_episodes_waiting_with_advice(tmp_path, live):
    outbox = recorded(tmp_path, "live wrong key", episodes=2)
    result = run_pass(outbox, client_for(live, key="aftr_" + "x" * 32))
    assert len(result.waiting) == 2
    assert "did not accept the API key" in result.error
    assert [b.state for b in list_bundles(outbox)] == [State.PENDING, State.PENDING]


def test_an_episode_without_policy_action_is_accepted_with_a_failed_check(tmp_path, live):
    outbox = recorded(tmp_path, "live no policy", policy=False, outcome="failure")
    client = client_for(live)
    run_pass(outbox, client)
    state = list_bundles(outbox)[0].read_state()
    assert state["state"] == "ended"
    assert state["check"] == {
        "ok": False,
        "fields": {"cameras": True, "joints": True, "driver": True, "policy_action": False, "outcome": True},
        "reasons": ["The episode has no policy action."],
    }
    assert client.run(state["run"]["id"])["outcome"] == "failed"
    assert client.check(STATION)["last_episode"]["check"]["ok"] is False


def test_a_pack_exports_from_the_real_server_and_loads_with_lerobot(tmp_path, live):
    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    root = tmp_path / "ds"
    with Logger(station=STATION, task=TASK, root=root, upload=False, model="live export") as log:
        record(log, frames=12, human=range(6, 12))
        record(log, frames=10, outcome="failure", policy=False)
    client = client_for(live)
    run_pass(root / "outbox", client)
    [pack] = pack_of(client, "live export")

    done = export_pack(client, station=STATION, pack_id=pack["id"], out=tmp_path / "export")

    ds = LeRobotDataset(done.repo_id, root=done.root)
    assert (ds.num_episodes, ds.num_frames) == (2, 22)
    assert {"intervention", "driver", "policy_action", "subtask_index", "next.success"} <= set(ds.meta.features)
    assert [bool(ds[i]["intervention"]) for i in range(12)] == [False] * 6 + [True] * 6
    assert hashlib.sha256(b"").hexdigest() not in {f["sha256"] for r in pack["runs"] for f in client.run_files(r["id"])}


def test_failure_events_marked_in_the_loop_reach_the_run_and_its_export(tmp_path, live):
    root = tmp_path / "ds"
    with Logger(station=STATION, task=TASK, root=root, upload=False, model="live failure events") as log:
        for i in range(12):
            log.frame(make_obs(i), np.full(6, i, dtype=np.float32), policy_action=np.full(6, i, dtype=np.float32))
            if i == 4:
                log.failure_event("wrong_grasp")
            if i == 10:
                log.failure_event("drop")
                log.failure_event("collision", frame=2)
        log.end("failure")
    client = client_for(live)
    assert run_pass(root / "outbox", client).refused == []
    [pack] = pack_of(client, "live failure events")
    events = [{"kind": "collision", "frame": 2}, {"kind": "wrong_grasp", "frame": 4}, {"kind": "drop", "frame": 10}]

    assert client.run(pack["runs"][0]["id"])["events"] == events

    done = export_pack(client, station=STATION, pack_id=pack["id"], out=tmp_path / "export")
    [episode] = [json.loads(line) for line in (done.root / "meta" / "aftershock_episodes.jsonl").read_text().splitlines()]
    assert (episode["outcome"], episode["frames"], episode["failure_events"]) == ("failed", 12, events)


def test_an_episode_the_logger_opened_while_recording_becomes_one_run_and_takes_no_driver_after_it_ended(tmp_path, live):
    with Logger(station=STATION, task=TASK, root=tmp_path / "ds", model="live driver") as log:
        for i in range(8):
            log.frame(make_obs(i), np.zeros(6, dtype=np.float32), driver="human" if i >= 4 else "policy")
        episode_id = log.end("success")
    client = client_for(live)
    [pack] = pack_of(client, "live driver")
    assert [client.run(r["id"])["episode_id"] for r in pack["runs"]] == [episode_id]
    assert client.driver(episode_id, "policy") == {"status": "complete"}


@pytest.mark.hub
def test_importing_an_episode_again_after_its_outbox_is_gone_gives_the_same_run_and_says_so(tmp_path, live, capsys):
    repo = HUB_REPOS["so101"]
    root = hub_fixture("so101")
    args = ["import-hub", repo, "--station", STATION, "--local", str(root), "--episodes", "1"]

    assert main([*args, "--root", str(tmp_path / "first")]) == 0
    [first] = list_bundles(tmp_path / "first")
    run = first.read_state()["run"]
    assert capsys.readouterr().out.splitlines()[-1].startswith(f"uploaded {first.id} ")

    # The outbox is gone, as on another machine: the import starts from nothing.
    assert main([*args, "--root", str(tmp_path / "second")]) == 0
    [second] = list_bundles(tmp_path / "second")
    assert (second.id, second.state, second.read_state()["run"]) == (first.id, State.ENDED, run)
    ref = second.episode["start"]["source_ref"]
    assert ref == (f"{repo}@{root.name}#1" if root.parent.name == "snapshots" else f"{repo}#1")
    assert capsys.readouterr().out.splitlines()[-1] == f"already imported {ref}: run {run['index']} of pack {run['pack_id']}, nothing was sent again"

    # The same outbox once more sends nothing and says the same.
    assert main([*args, "--root", str(tmp_path / "second")]) == 0
    assert capsys.readouterr().out.splitlines()[-1] == f"already imported {ref}: run {run['index']} of pack {run['pack_id']}, nothing was sent again"

    [pack] = pack_of(client_for(live), repo)
    assert [r["id"] for r in pack["runs"]] == [run["id"]]
