"""The AfterShock ingest protocol v1 over HTTP. One method per request in the contract."""

from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import quote, urljoin

import httpx

from .errors import AftershockError

ENV_URL = "AFTERSHOCK_URL"
ENV_KEY = "AFTERSHOCK_API_KEY"
# Vercel Deployment Protection lets a request through when it carries the project's automation secret in this header.
ENV_BYPASS = "VERCEL_AUTOMATION_BYPASS_SECRET"
BYPASS_HEADER = "x-vercel-protection-bypass"


class Refused(AftershockError):
    """The server understood the request and said no. Sending it again will not help."""

    def __init__(self, status: int, reasons: list[str]):
        super().__init__("; ".join(reasons))
        self.status = status
        self.reasons = reasons


class Unauthorized(AftershockError):
    pass


class NotFound(AftershockError):
    pass


class Retry(AftershockError):
    """Network trouble or a server error. The same request is safe to send again."""


def _reasons(body: object, status: int) -> list[str]:
    """Errors are {error, reason, reasons?, issues?}; a refusal lists plain sentences in `reasons`."""
    if not isinstance(body, dict):
        return [f"The server answered {status} without an explanation."]
    out: list[str] = []
    for key in ("reasons", "issues"):
        for item in body.get(key) or []:
            out.append(item if isinstance(item, str) else str(item.get("message") or item.get("reason") or item))
    check = body.get("check")
    if not out and isinstance(check, dict):
        out.extend(check.get("reasons") or [])
    if not out and body.get("reason"):
        out.append(str(body["reason"]))
    if not out:
        out.append(str(body.get("error") or f"The server answered {status}."))
    return out


class IngestClient:
    def __init__(self, base_url: str, api_key: str, *, timeout: float = 30.0, transport: httpx.BaseTransport | None = None):
        self.base_url = base_url.rstrip("/")
        secret = os.environ.get(ENV_BYPASS)
        self._bypass = {BYPASS_HEADER: secret} if secret else {}
        self._api = httpx.Client(
            base_url=self.base_url,
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json", **self._bypass},
            timeout=timeout,
            transport=transport,
        )
        # Signed URLs point at file storage. The API key must never travel there.
        self._storage = httpx.Client(timeout=httpx.Timeout(timeout, write=300.0, read=300.0), transport=transport)

    def _for_storage(self, url: str) -> dict:
        """The bypass header when the signed URL is on the server's own origin (the fs store); nothing for a storage host."""
        here, there = httpx.URL(self.base_url), httpx.URL(url)
        return self._bypass if (here.scheme, here.host, here.port) == (there.scheme, there.host, there.port) else {}

    @classmethod
    def from_env(cls, base_url: str | None = None, api_key: str | None = None) -> "IngestClient | None":
        base_url = base_url or os.environ.get(ENV_URL)
        api_key = api_key or os.environ.get(ENV_KEY)
        if not base_url or not api_key:
            return None
        return cls(base_url, api_key)

    def close(self) -> None:
        self._api.close()
        self._storage.close()

    def _call(self, method: str, path: str, body: dict | None = None, params: dict | None = None, timeout: float | None = None):
        try:
            response = self._api.request(
                method, path, json=body, params=params, timeout=httpx.USE_CLIENT_DEFAULT if timeout is None else timeout
            )
        except httpx.HTTPError as err:
            raise Retry(f"Could not reach {self.base_url}: {err.__class__.__name__}: {err}") from None
        status = response.status_code
        try:
            data = response.json()
        except ValueError:
            data = None
        if 200 <= status < 300:
            return data
        if status in (401, 403):
            raise Unauthorized(
                f"The server at {self.base_url} did not accept the API key. Make a new key on My account and set {ENV_KEY}."
            )
        if status == 404:
            raise NotFound("; ".join(_reasons(data, status)))
        if status in (408, 425, 429) or status >= 500:
            raise Retry(f"The server answered {status} to {method} {path}.")
        raise Refused(status, _reasons(data, status))

    def start(self, body: dict, timeout: float | None = None) -> dict:
        try:
            return self._call("POST", "/api/v1/episodes", body, timeout=timeout)
        except NotFound:
            raise Refused(404, [f'The server does not know a station named "{body["station"]}".']) from None

    def uploads(self, episode_id: str, files: list[dict]) -> list[dict]:
        return self._call("POST", f"/api/v1/episodes/{episode_id}/uploads", {"files": files})["files"]

    def put(self, grant: dict, path: Path, content_type: str) -> None:
        url = urljoin(self.base_url + "/", grant["url"])
        headers = {"Content-Type": content_type, **(grant.get("headers") or {}), **self._for_storage(url)}
        headers["Content-Length"] = str(path.stat().st_size)
        try:
            with path.open("rb") as f:
                blocks = iter(lambda: f.read(1 << 20), b"")
                response = self._storage.request(grant.get("method", "PUT"), url, content=blocks, headers=headers)
        except httpx.HTTPError as err:
            raise Retry(f"Upload of {grant['name']} was cut off: {err.__class__.__name__}: {err}") from None
        if response.status_code == 422:
            # The store compared the bytes with what the URL was signed for and they differ. Sending them again cannot help.
            try:
                data = response.json()
            except ValueError:
                data = None
            raise Refused(422, [f'The file "{grant["name"]}" was not stored. {reason}' for reason in _reasons(data, 422)])
        if not 200 <= response.status_code < 300:
            raise Retry(f"Upload of {grant['name']} was answered with {response.status_code}.")

    def end(self, episode_id: str, outcome: str, manifest: dict) -> dict:
        return self._call("POST", f"/api/v1/episodes/{episode_id}/end", {"outcome": outcome, "manifest": manifest})

    def driver(self, episode_id: str, driver: str, timeout: float | None = None) -> dict:
        """Who drives the open episode now. {status: "open" | "complete"}; a complete episode takes no driver any more."""
        return self._call("POST", f"/api/v1/episodes/{episode_id}/driver", {"driver": driver}, timeout=timeout)

    def check(self, station: str) -> dict:
        return self._call("GET", f"/api/v1/stations/{quote(station, safe='')}/check")

    def station(self, station: str, timeout: float | None = None) -> dict:
        """{name, task (the task in use, or None), cameras: [names]}"""
        return self._call("GET", f"/api/v1/stations/{quote(station, safe='')}", timeout=timeout)

    def packs(self, station: str) -> list[dict]:
        return self._call("GET", "/api/v1/packs", params={"station": station})["packs"]

    def run(self, run_id: str) -> dict:
        return self._call("GET", f"/api/v1/runs/{run_id}")["run"]

    def run_files(self, run_id: str) -> list[dict]:
        return self._call("GET", f"/api/v1/runs/{run_id}/files")["files"]

    def download(self, url: str, dst: Path) -> None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        url = urljoin(self.base_url + "/", url)
        try:
            with self._storage.stream("GET", url, headers=self._for_storage(url)) as response:
                if response.status_code != 200:
                    raise Retry(f"Download of {dst.name} was answered with {response.status_code}.")
                with dst.open("wb") as f:
                    for block in response.iter_bytes(1 << 20):
                        f.write(block)
        except httpx.HTTPError as err:
            raise Retry(f"Download of {dst.name} was cut off: {err.__class__.__name__}: {err}") from None
