"""AfterShock runner protocol v1, plane B: the local HTTP endpoints the Run screen calls from the browser.

Bound to 127.0.0.1. Every call carries the session token, as `Authorization: Bearer <token>` or, for the
MJPEG stream that an <img> element loads without headers, as `?token=<token>`. Cross-origin answers are
given to the one AfterShock origin named at start and to no other.

The runner drives the arm of one station, the one named with --station. Every status says which, and every
command must name it in the `X-AfterShock-Station` header: a page of another station is refused, so a takeover
can only reach the arm of the station the person is on.
"""

from __future__ import annotations

import hmac
import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np
from aftershock.errors import AftershockError

from .control import Controller, Refused

BOUNDARY = "frame"
STATION_HEADER = "X-AfterShock-Station"


def jpeg(image: np.ndarray, quality: int = 80) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.fromarray(image).save(out, format="JPEG", quality=quality)
    return out.getvalue()


class ControlLoop:
    """Calls controller.tick() at the robot's frame rate on its own thread."""

    def __init__(self, controller: Controller, fps: float, on_error=lambda message: None):
        self.controller, self.period = controller, 1.0 / fps
        self._on_error = on_error
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="aftershock-control", daemon=True)

    def start(self) -> "ControlLoop":
        self._thread.start()
        return self

    def _run(self) -> None:
        due = time.monotonic()
        while not self._stop.is_set():
            try:
                self.controller.tick()
            except Exception as err:  # one bad step must not end the session; the operator sees why
                self.controller.note = f"{type(err).__name__}: {err}"
                self._on_error(self.controller.note)
            due += self.period
            now = time.monotonic()
            if due < now:
                due = now
            self._stop.wait(due - now)

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)


class DriveServer:
    def __init__(self, controller: Controller, *, token: str, origin: str, station: str, port: int = 8642, host: str = "127.0.0.1"):
        if not station:
            raise AftershockError("The runner needs the station it drives: give --station.")
        self.controller, self.token, self.station = controller, token, station
        self.origin = origin.rstrip("/")
        self._stopping = threading.Event()
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_OPTIONS(self):
                server._preflight(self)

            def do_GET(self):
                server._handle(self, "GET")

            def do_POST(self):
                server._handle(self, "POST")

        self._http = ThreadingHTTPServer((host, port), Handler)
        self._http.daemon_threads = True

    @property
    def port(self) -> int:
        return self._http.server_address[1]

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> "DriveServer":
        threading.Thread(target=self._http.serve_forever, name="aftershock-drive-http", daemon=True).start()
        return self

    def stop(self) -> None:
        self._stopping.set()
        self._http.shutdown()
        self._http.server_close()

    def _cors(self, handler: BaseHTTPRequestHandler) -> dict[str, str]:
        if handler.headers.get("Origin") != self.origin:
            return {}
        return {"Access-Control-Allow-Origin": self.origin, "Vary": "Origin"}

    def _send(self, handler: BaseHTTPRequestHandler, status: int, body: dict | None, extra: dict[str, str] | None = None) -> None:
        data = b"" if body is None else json.dumps(body).encode()
        handler.send_response(status)
        for name, value in {**self._cors(handler), **(extra or {})}.items():
            handler.send_header(name, value)
        if body is not None:
            handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(data)))
        handler.send_header("Cache-Control", "no-store")
        handler.end_headers()
        handler.wfile.write(data)

    def _preflight(self, handler: BaseHTTPRequestHandler) -> None:
        """A browser sends no token on a preflight, so the origin alone decides."""
        if handler.headers.get("Origin") != self.origin:
            return self._send(handler, 403, {"error": "origin", "reason": "This runner answers one AfterShock address only."})
        self._send(handler, 204, None, {
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": f"Authorization, Content-Type, {STATION_HEADER}",
            "Access-Control-Allow-Private-Network": "true",
            "Access-Control-Max-Age": "600",
        })

    def _status(self) -> dict:
        return {**self.controller.status(), "station": self.station}

    def _wrong_station(self, handler: BaseHTTPRequestHandler) -> str | None:
        """Why a command may not move this arm, or None when it names this runner's station."""
        named = handler.headers.get(STATION_HEADER)
        if named == self.station:
            return None
        if not named:
            return f"The call did not say which station it is for. This runner drives {self.station} only."
        return f"This runner drives {self.station}, and the page that called it works on {named}. Open the Run screen of {self.station} to drive this arm."

    def _authorized(self, handler: BaseHTTPRequestHandler, query: dict) -> bool:
        header = handler.headers.get("Authorization") or ""
        given = header[7:] if header.startswith("Bearer ") else (query.get("token") or [""])[0]
        return hmac.compare_digest(given.encode(), self.token.encode())

    def _handle(self, handler: BaseHTTPRequestHandler, method: str) -> None:
        url = urlparse(handler.path)
        query = parse_qs(url.query)
        length = int(handler.headers.get("Content-Length") or 0)
        raw = handler.rfile.read(length) if length else b""
        origin = handler.headers.get("Origin")
        if origin is not None and origin != self.origin:
            return self._send(handler, 403, {"error": "origin", "reason": "This runner answers one AfterShock address only."})
        if not self._authorized(handler, query):
            return self._send(handler, 401, {"error": "token", "reason": "The session token is missing or wrong. Paste the token the runner printed into the Run screen."})
        try:
            body = json.loads(raw) if raw else {}
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self._send(handler, 400, {"error": "invalid", "reason": "The request body must be a JSON object."})

        controller = self.controller
        if method == "POST" and (wrong := self._wrong_station(handler)):
            return self._send(handler, 409, {"error": "station", "reason": wrong, "status": self._status()})
        try:
            if method == "GET" and url.path == "/status":
                return self._send(handler, 200, self._status())
            if method == "GET" and url.path.startswith("/stream/") and url.path.endswith(".mjpg"):
                return self._stream(handler, url.path[len("/stream/"):-len(".mjpg")])
            if method == "POST" and url.path == "/run":
                model = body.get("model")
                if not isinstance(model, str) or not model:
                    raise Refused("run needs a model.")
                controller.run(model, body.get("planner"), body.get("task"))
            elif method == "POST" and url.path == "/pause":
                controller.pause()
            elif method == "POST" and url.path == "/takeover":
                controller.takeover()
            elif method == "POST" and url.path == "/handback":
                controller.handback()
            elif method == "POST" and url.path == "/end":
                controller.end(body.get("outcome"))
            elif method == "POST" and url.path == "/event":
                controller.failure_event(body.get("kind"))
            elif method == "POST" and url.path == "/settings":
                controller.set_jump_threshold(body.get("jump_threshold_deg"))
            else:
                return self._send(handler, 404, {"error": "not_found", "reason": f"There is no {method} {url.path}."})
        except Refused as refusal:
            return self._send(handler, 409, {"error": "refused", "reason": str(refusal), "status": self._status()})
        except AftershockError as err:
            return self._send(handler, 409, {"error": "failed", "reason": str(err), "status": self._status()})
        self._send(handler, 200, self._status())

    def _stream(self, handler: BaseHTTPRequestHandler, camera: str) -> None:
        if camera not in self.controller.robot.cameras:
            names = ", ".join(self.controller.robot.cameras)
            return self._send(handler, 404, {"error": "not_found", "reason": f'There is no camera "{camera}". Cameras: {names}.'})
        handler.send_response(200)
        for name, value in self._cors(handler).items():
            handler.send_header(name, value)
        handler.send_header("Content-Type", f"multipart/x-mixed-replace; boundary={BOUNDARY}")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Connection", "close")
        handler.end_headers()
        period = 1.0 / self.controller.robot.fps
        try:
            while not self._stopping.is_set():
                image = self.controller.image(camera)
                if image is not None:
                    data = jpeg(image)
                    handler.wfile.write(
                        f"--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data + b"\r\n"
                    )
                    handler.wfile.flush()
                time.sleep(period)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        handler.close_connection = True
