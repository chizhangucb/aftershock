"""The runner talks to the server through JobClient. The Vercel protection bypass header goes with those requests and with no other."""

import httpx
import pytest

from aftershock_runner.protocol import JobClient

SERVER = "https://aftershock-preview.example.test"
STORAGE = "https://store.blob.example.test"
HEADER = "x-vercel-protection-bypass"
JOB = "11111111-1111-4111-8111-111111111111"


@pytest.fixture
def sent():
    requests: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if "/signed" in request.url.path:
            return httpx.Response(200, content=b"bytes")
        return httpx.Response(200, json={"runner_id": "r", "job": None, "files": [], "cancel": False})

    return requests, httpx.MockTransport(answer)


def conversation(tmp_path, transport) -> None:
    """What a training runner sends: register, claim, the dataset listing, an event, then a file from a storage host and one from the server."""
    client = JobClient(SERVER, "aftr_test_only", transport=transport)
    runner = client.register({"name": "test"})
    client.claim(runner, "22222222-2222-4222-8222-222222222222")
    client.dataset(f"/api/v1/train-jobs/{JOB}/dataset")
    client.event(JOB, {"seq": 1, "state": "preparing"})
    client.download(f"{STORAGE}/signed/get", tmp_path / "a.parquet")
    client.download("/signed/get", tmp_path / "b.parquet")
    client.close()


def test_the_header_goes_with_every_job_request_and_never_to_the_storage_host(tmp_path, sent, monkeypatch):
    requests, transport = sent
    monkeypatch.setenv("VERCEL_AUTOMATION_BYPASS_SECRET", "test-only-value")

    conversation(tmp_path, transport)

    assert [(r.method, r.url.host, r.url.path, r.headers.get(HEADER)) for r in requests] == [
        ("POST", "aftershock-preview.example.test", "/api/v1/runner/register", "test-only-value"),
        ("POST", "aftershock-preview.example.test", "/api/v1/runner/claim", "test-only-value"),
        ("GET", "aftershock-preview.example.test", f"/api/v1/train-jobs/{JOB}/dataset", "test-only-value"),
        ("POST", "aftershock-preview.example.test", f"/api/v1/runner/jobs/{JOB}/events", "test-only-value"),
        ("GET", "store.blob.example.test", "/signed/get", None),
        ("GET", "aftershock-preview.example.test", "/signed/get", "test-only-value"),
    ]


@pytest.mark.parametrize("value", [None, ""])
def test_no_header_is_sent_when_the_variable_is_unset_or_empty(tmp_path, sent, monkeypatch, value):
    requests, transport = sent
    monkeypatch.delenv("VERCEL_AUTOMATION_BYPASS_SECRET", raising=False)
    if value is not None:
        monkeypatch.setenv("VERCEL_AUTOMATION_BYPASS_SECRET", value)

    conversation(tmp_path, transport)

    assert len(requests) == 6
    assert [r.headers.get(HEADER) for r in requests] == [None] * 6


def test_the_drive_server_and_its_log_never_carry_the_value(monkeypatch):
    """The runner's own HTTP server on 127.0.0.1 answers the browser. Nothing in the package reads the variable but the shared client."""
    from pathlib import Path

    import aftershock_runner

    sources = [p for p in Path(aftershock_runner.__file__).parent.rglob("*.py")]
    assert sources
    for source in sources:
        text = source.read_text()
        assert "VERCEL_AUTOMATION_BYPASS_SECRET" not in text, source
        assert "x-vercel-protection-bypass" not in text.lower(), source
