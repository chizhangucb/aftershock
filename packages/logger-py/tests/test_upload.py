"""The uploader against the contract test double (tests/contract_double.py), not against a real server."""

import hashlib

import pytest
from conftest import TASK, record
from contract_double import API_KEY, ContractTestDouble

from aftershock import Logger
from aftershock.bundle import State, list_bundles
from aftershock.client import IngestClient
from aftershock.uploader import advance, retry_refused, run_pass

PUT = r"/_storage/.*"


def recorded(tmp_path, episodes=1, **kwargs):
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root, upload=False) as log:
        for _ in range(episodes):
            record(log, frames=8, **kwargs)
    return root / "outbox"


def client_for(double, key=API_KEY):
    return IngestClient(double.url, key, timeout=5.0)


class Crash(BaseException):
    """Stands for the process dying: nothing after it runs, not even error handling."""


def test_one_episode_sends_exactly_the_requests_in_the_contract(tmp_path, double):
    outbox = recorded(tmp_path, human=range(2, 4))
    bundle = list_bundles(outbox)[0]
    manifest = bundle.manifest
    start = bundle.episode["start"]

    result = run_pass(outbox, client_for(double))

    eid = bundle.id
    assert result.ended == [eid] and result.done
    assert double.requests == [
        ("POST", "/api/v1/episodes"),
        ("POST", f"/api/v1/episodes/{eid}/uploads"),
        ("PUT", f"/_storage/{eid}/frames.parquet"),
        ("PUT", f"/_storage/{eid}/videos/top.mp4"),
        ("PUT", f"/_storage/{eid}/videos/wrist.mp4"),
        ("POST", f"/api/v1/episodes/{eid}/end"),
    ]
    sent = {path: body for _, path, body in double.bodies}
    assert sent["/api/v1/episodes"] == start
    assert sent[f"/api/v1/episodes/{eid}/uploads"] == {
        "files": [
            {**manifest["files"][0], "content_type": "application/vnd.apache.parquet"},
            {**manifest["files"][1], "content_type": "video/mp4"},
            {**manifest["files"][2], "content_type": "video/mp4"},
        ]
    }
    assert sent[f"/api/v1/episodes/{eid}/end"] == {"outcome": "success", "manifest": manifest}
    for f in manifest["files"]:
        blob = double.blobs[(eid, f["name"])]
        assert (len(blob), hashlib.sha256(blob).hexdigest()) == (f["size"], f["sha256"])
    assert double.key_seen_by_storage is False

    state = bundle.read_state()
    assert state["state"] == "ended"
    assert state["check"] == {
        "ok": True,
        "fields": {"cameras": True, "joints": True, "driver": True, "policy_action": True, "outcome": True},
        "reasons": [],
    }
    assert double.runs[state["run"]["id"]]["outcome"] == "completed_with_help"
    assert sorted(p.name for p in bundle.path.iterdir()) == ["episode.json", "manifest.json", "state.json"]


def test_a_crash_between_uploads_resumes_without_sending_a_stored_file_again(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]

    dying = client_for(double)
    real_put = dying.put
    puts = []

    def put_then_die(grant, path, content_type):
        if puts:
            raise Crash()
        puts.append(grant["name"])
        real_put(grant, path, content_type)

    dying.put = put_then_die
    with pytest.raises(Crash):
        advance(bundle, dying)
    assert bundle.state is State.UPLOADING
    assert double.count("PUT", PUT) == 1

    result = run_pass(outbox, client_for(double))

    assert result.ended == [bundle.id]
    eid = bundle.id
    assert [p for m, p in double.requests if m == "PUT"] == [
        f"/_storage/{eid}/frames.parquet",
        f"/_storage/{eid}/videos/top.mp4",
        f"/_storage/{eid}/videos/wrist.mp4",
    ]
    assert double.count("POST", "/api/v1/episodes") == 1
    assert double.count("POST", r"/api/v1/episodes/.*/end") == 1
    assert len(double.runs) == 1


def test_a_crash_after_the_server_accepted_the_end_does_not_make_a_second_run(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]

    dying = client_for(double)
    real_end = dying.end

    def end_then_die(*args):
        real_end(*args)
        raise Crash()

    dying.end = end_then_die
    with pytest.raises(Crash):
        advance(bundle, dying)
    assert bundle.state is State.UPLOADING and len(double.runs) == 1
    first_run = next(iter(double.runs))

    run_pass(outbox, client_for(double))

    assert bundle.state is State.ENDED
    assert bundle.read_state()["run"]["id"] == first_run
    assert len(double.runs) == 1
    assert double.count("PUT", PUT) == 3


def test_replaying_a_finished_episode_from_scratch_changes_nothing_on_the_server(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]
    payload = {p.name: p.read_bytes() for p in [bundle.path / "frames.parquet", *sorted((bundle.path / "videos").iterdir())]}
    run_pass(outbox, client_for(double))
    run_id = bundle.read_state()["run"]["id"]

    assert run_pass(outbox, client_for(double)).ended == []
    assert len(double.requests) == 6

    (bundle.path / "videos").mkdir()
    (bundle.path / "frames.parquet").write_bytes(payload["frames.parquet"])
    for name in ("top.mp4", "wrist.mp4"):
        (bundle.path / "videos" / name).write_bytes(payload[name])
    bundle.set_state(State.PENDING)
    run_pass(outbox, client_for(double))

    assert bundle.read_state()["run"]["id"] == run_id
    assert len(double.runs) == 1
    assert double.count("PUT", PUT) == 3


def test_offline_then_online(tmp_path, double, monkeypatch):
    monkeypatch.setenv("AFTERSHOCK_URL", double.url)
    monkeypatch.setenv("AFTERSHOCK_API_KEY", API_KEY)
    double.stop()
    root = tmp_path / "ds"
    with Logger(station="so101-01", task=TASK, root=root) as log:
        record(log, frames=8)
        record(log, frames=8)
    waiting = list_bundles(root / "outbox")
    assert [b.state for b in waiting] == [State.PENDING, State.PENDING]
    assert "Could not reach" in waiting[0].read_state()["last_error"]

    double.start()
    with Logger(station="so101-01", task=TASK, root=root) as log:
        record(log, frames=8)

    assert [b.state for b in list_bundles(root / "outbox")] == [State.ENDED] * 3
    assert len(double.runs) == 3
    assert double.count("PUT", PUT) == 9


@pytest.mark.parametrize("route", ["start", "uploads", "put", "end"])
def test_a_503_on_any_step_is_retried_and_ends_with_one_run(tmp_path, double, route):
    outbox = recorded(tmp_path)
    double.fail[route] = 1

    first = run_pass(outbox, client_for(double))
    assert not first.done and "503" in first.error
    assert list_bundles(outbox)[0].read_state()["attempts"] == 1

    second = run_pass(outbox, client_for(double))
    assert second.done and len(second.ended) == 1
    assert len(double.runs) == 1


def test_a_refused_episode_keeps_the_servers_reasons_and_is_not_sent_again(tmp_path):
    double = ContractTestDouble(stations={"so101-01": ["top", "side"]}).start()
    try:
        outbox = recorded(tmp_path)
        bundle = list_bundles(outbox)[0]

        result = run_pass(outbox, client_for(double))

        assert result.refused == [bundle.id] and result.done
        state = bundle.read_state()
        assert state["state"] == "refused"
        assert state["reasons"] == ['The station has no camera named "wrist". It has: top, side.']
        assert (bundle.path / "frames.parquet").exists()

        run_pass(outbox, client_for(double))
        assert len(double.requests) == 1

        double.stations["so101-01"] = ["top", "side", "wrist"]
        assert retry_refused(outbox) == 1
        assert run_pass(outbox, client_for(double)).ended == [bundle.id]
    finally:
        double.stop()


def test_an_unknown_station_is_refused_with_its_name(tmp_path):
    double = ContractTestDouble(stations={"other": ["top"]}).start()
    try:
        outbox = recorded(tmp_path)
        run_pass(outbox, client_for(double))
        assert list_bundles(outbox)[0].read_state()["reasons"] == ['The server does not know a station named "so101-01".']
    finally:
        double.stop()


def test_a_file_changed_after_the_manifest_is_refused_at_the_end(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]
    with (bundle.path / "videos" / "top.mp4").open("ab") as f:
        f.write(b"extra")

    run_pass(outbox, client_for(double))

    assert bundle.read_state()["reasons"] == ['The file "videos/top.mp4" is not stored, or its size or hash differs from the manifest.']
    assert double.episodes[bundle.id]["status"] == "open"


def test_a_wrong_api_key_leaves_the_episode_waiting_with_advice(tmp_path, double):
    outbox = recorded(tmp_path, episodes=2)

    result = run_pass(outbox, client_for(double, key="aftr_wrong"))

    assert len(result.waiting) == 2
    assert "did not accept the API key" in result.error
    assert [b.state for b in list_bundles(outbox)] == [State.PENDING, State.PENDING]
    assert double.count("POST", "/api/v1/episodes") == 1


def test_an_episode_without_policy_action_is_accepted_with_a_failed_check(tmp_path, double):
    outbox = recorded(tmp_path, policy=False, outcome="failure")
    run_pass(outbox, client_for(double))
    state = list_bundles(outbox)[0].read_state()
    assert state["state"] == "ended"
    assert state["check"]["ok"] is False
    assert state["check"]["fields"]["policy_action"] is False
    assert state["check"]["reasons"] == ["The episode has no policy action."]
    assert double.runs[state["run"]["id"]]["outcome"] == "failed"


def test_a_bundle_left_half_built_by_a_crash_is_finished_on_the_next_start(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]
    (bundle.path / "manifest.json").unlink()
    for video in (bundle.path / "videos").iterdir():
        video.unlink()
    bundle.set_state(State.BUILDING)

    result = run_pass(outbox, client_for(double))

    assert result.ended == [bundle.id]
    assert double.runs[bundle.read_state()["run"]["id"]]["frames"] == 8


def test_a_bundle_whose_episode_never_reached_the_dataset_is_reported_not_uploaded(tmp_path, double):
    outbox = recorded(tmp_path)
    bundle = list_bundles(outbox)[0]
    episode = bundle.episode
    episode["episode_index"] = 1
    (bundle.path / "episode.json").write_text(__import__("json").dumps(episode))
    bundle.set_state(State.BUILDING)

    run_pass(outbox, client_for(double))

    state = bundle.read_state()
    assert state["state"] == "refused"
    assert "it was not saved before the process stopped" in state["reasons"][0]
    assert double.requests == []
