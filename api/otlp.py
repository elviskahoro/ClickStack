"""OTLP/HTTP receiver as a Vercel Python Function.

`vercel.json` rewrites `/v1/{logs,traces,metrics}` here, so an OpenTelemetry
Collector `otlphttp` exporter can point at the deployment's origin. A function
has no process to buffer in, so every request is loaded to Hotdata before it
returns (Batcher with max_rows=1). Send reasonably large batches.

Env: HOTDATA_API_KEY, HOTDATA_WORKSPACE, HOTDATA_DATABASE, INGEST_TOKEN
(required), optional HOTDATA_SCHEMA, HOTDATA_API_URL.
"""

from __future__ import annotations

import gzip
import os
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "packages/hotdata-ingest/src"))

from hotdata_ingest.loader import Batcher, HotdataSink  # noqa: E402
from hotdata_ingest.server import authorized, handle  # noqa: E402

MAX_BODY = 4 * 1024 * 1024  # Vercel's request body limit is 4.5 MB

_batcher: Batcher | None = None


def _get_batcher() -> Batcher:
    global _batcher
    if _batcher is None:
        sink = HotdataSink(
            api_key=os.environ["HOTDATA_API_KEY"],
            workspace_id=os.environ["HOTDATA_WORKSPACE"],
            database_id=os.environ["HOTDATA_DATABASE"],
            schema=os.environ.get("HOTDATA_SCHEMA", "default"),
            host=os.environ.get("HOTDATA_API_URL"),
        )
        # max_rows=1: flush every request before the function returns.
        _batcher = Batcher(sink, max_rows=1)
    return _batcher


class handler(BaseHTTPRequestHandler):  # noqa: N801 (name required by the runtime)
    def _reply(self, code: int, body: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802
        token = os.environ.get("INGEST_TOKEN", "")
        if not token or not authorized(token, self.headers.get("Authorization", "")):
            return self._reply(401, b'{"error":"unauthorized"}')
        signal = parse_qs(urlparse(self.path).query).get("signal", [""])[0]
        length = int(self.headers.get("Content-Length", "0"))
        if length > MAX_BODY:
            return self._reply(413, b'{"error":"payload too large"}')
        body = self.rfile.read(length)
        if self.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        code, out = handle(
            _get_batcher(),
            f"/v1/{signal}",
            self.headers.get("Content-Type", ""),
            body,
        )
        self._reply(code, out)
