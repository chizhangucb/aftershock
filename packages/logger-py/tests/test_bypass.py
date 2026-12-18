"""The Vercel protection bypass header: on every request to the server when the variable is set, never on a storage host."""

import httpx
import pytest

from aftershock.client import IngestClient

SERVER = "https://aftershock-preview.example.test"
STORAGE = "https://store.blob.example.test"
HEADER = "x-vercel-protection-bypass"


@pytest.fixture
def sent():
    """Every request the client makes, answered the way the server and the store would."""
    requests: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.method == "PUT" or "/signed" in request.url.path:
            return httpx.Response(200, content=b"bytes")
        return httpx.Response(200, json={"name": "so101-01", "task": None, "cameras": [], "files": [], "packs": []})

    return requests, httpx.MockTransport(answer)


def exchange(tmp_path, transport) -> None:
    """One API call, then an upload and a download on the storage host, then the same two on the server's own origin."""
    file = tmp_path / "top.mp4"
    file.write_bytes(b"bytes")
    client = IngestClient(SERVER, "aftr_test_only", transport=transport)
    client.station("so101-01")
    for host in (STORAGE, ""):
        client.put({"name": "videos/top.mp4", "method": "PUT", "url": f"{host}/signed/put"}, file, "video/mp4")
        client.download(f"{host}/signed/get", tmp_path / "out.mp4")
    client.close()


def test_the_header_goes_to_the_server_and_never_to_the_storage_host(tmp_path, sent, monkeypatch):
    requests, transport = sent
    monkeypatch.setenv("VERCEL_AUTOMATION_BYPASS_SECRET", "test-only-value")

    exchange(tmp_path, transport)

    assert [(r.method, r.url.host, r.url.path, r.headers.get(HEADER)) for r in requests] == [
        ("GET", "aftershock-preview.example.test", "/api/v1/stations/so101-01", "test-only-value"),
        ("PUT", "store.blob.example.test", "/signed/put", None),
        ("GET", "store.blob.example.test", "/signed/get", None),
        ("PUT", "aftershock-preview.example.test", "/signed/put", "test-only-value"),
        ("GET", "aftershock-preview.example.test", "/signed/get", "test-only-value"),
    ]


@pytest.mark.parametrize("value", [None, ""])
def test_no_header_is_sent_when_the_variable_is_unset_or_empty(tmp_path, sent, monkeypatch, value):
    requests, transport = sent
    if value is not None:
        monkeypatch.setenv("VERCEL_AUTOMATION_BYPASS_SECRET", value)

    exchange(tmp_path, transport)

    assert len(requests) == 5
    assert [r.headers.get(HEADER) for r in requests] == [None] * 5


@pytest.mark.parametrize("other", ["http://aftershock-preview.example.test", "https://aftershock-preview.example.test:8443", "https://aftershock-preview.example.test.evil.example.test"])
def test_another_scheme_port_or_host_is_another_origin(tmp_path, sent, monkeypatch, other):
    requests, transport = sent
    monkeypatch.setenv("VERCEL_AUTOMATION_BYPASS_SECRET", "test-only-value")
    client = IngestClient(SERVER, "aftr_test_only", transport=transport)

    client.download(f"{other}/signed/get", tmp_path / "out.mp4")

    assert [r.headers.get(HEADER) for r in requests] == [None]
