"""OTLP/HTTP receiver (logs, traces, metrics) -> Hotdata.

Point an OpenTelemetry Collector `otlphttp` exporter (or any OTLP/HTTP sender)
at this server. Supports `application/json` and `application/x-protobuf`.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from . import convert
from .loader import Batcher, HotdataSink

log = logging.getLogger("hotdata_ingest")

MAX_BODY = 32 * 1024 * 1024


def handle(batcher: Batcher, path: str, content_type: str, body: bytes) -> tuple[int, bytes]:
    kind = {"/v1/logs": "logs", "/v1/traces": "traces", "/v1/metrics": "metrics"}.get(path)
    if kind is None:
        return 404, b'{"error":"not found"}'
    try:
        if content_type.startswith("application/x-protobuf"):
            payload: dict[str, Any] = convert.from_protobuf(kind, body)
        elif content_type.startswith("application/json"):
            payload = json.loads(body or b"{}")
        else:
            return 415, b'{"error":"use application/json or application/x-protobuf"}'
        if kind == "logs":
            batcher.add("otel_logs", convert.logs_rows(payload))
        elif kind == "traces":
            batcher.add("otel_traces", convert.traces_rows(payload))
        else:
            for table, rows in convert.metrics_rows(payload).items():
                batcher.add(table, rows)
    except (ValueError, KeyError, TypeError) as err:
        return 400, json.dumps({"error": f"bad OTLP payload: {err}"}).encode()
    except Exception:
        # A failed flush: tell the sender to retry (rows were re-buffered).
        log.exception("ingest failed")
        return 503, b'{"error":"load to Hotdata failed, retry"}'
    return 200, b"{}"


def authorized(token: str | None, header: str) -> bool:
    """Constant-time bearer check; `token=None` means auth is disabled."""
    if token is None:
        return True
    return hmac.compare_digest(header.encode(), f"Bearer {token}".encode())


def make_handler(batcher: Batcher, token: str | None = None):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            if not authorized(token, self.headers.get("Authorization", "")):
                out = b'{"error":"unauthorized"}'
                self.send_response(401)
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)
                return
            length = int(self.headers.get("Content-Length", "0"))
            if length > MAX_BODY:
                code, out = 413, b'{"error":"payload too large"}'
            else:
                body = self.rfile.read(length)
                if self.headers.get("Content-Encoding") == "gzip":
                    import gzip

                    body = gzip.decompress(body)
                code, out = handle(
                    batcher,
                    self.path.split("?")[0],
                    self.headers.get("Content-Type", ""),
                    body,
                )
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200 if self.path == "/healthz" else 404)
            self.end_headers()

        def log_message(self, fmt: str, *args: Any) -> None:
            log.debug(fmt, *args)

    return Handler


def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
    sink = HotdataSink(
        api_key=os.environ["HOTDATA_API_KEY"],
        workspace_id=os.environ["HOTDATA_WORKSPACE"],
        database_id=os.environ["HOTDATA_DATABASE"],
        schema=os.environ.get("HOTDATA_SCHEMA", "default"),
        host=os.environ.get("HOTDATA_API_URL"),
    )
    batcher = Batcher(
        sink,
        max_rows=int(os.environ.get("BATCH_MAX_ROWS", "10000")),
        max_age_s=float(os.environ.get("BATCH_MAX_AGE_S", "5")),
    )
    token = os.environ.get("INGEST_TOKEN") or None
    if token is None and os.environ.get("INGEST_ALLOW_ANONYMOUS") != "1":
        raise SystemExit(
            "Set INGEST_TOKEN (senders send `Authorization: Bearer <token>`), "
            "or INGEST_ALLOW_ANONYMOUS=1 on a trusted private network."
        )
    stop = threading.Event()

    def flusher() -> None:
        while not stop.wait(1.0):
            for table in batcher.due():
                try:
                    batcher.flush(table)
                except Exception:
                    pass  # logged and re-buffered by Batcher.flush

    threading.Thread(target=flusher, daemon=True).start()
    port = int(os.environ.get("PORT", "4318"))
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(batcher, token))
    log.info("listening on :%d", port)
    try:
        server.serve_forever()
    finally:
        stop.set()
        batcher.flush_all()


if __name__ == "__main__":
    main()
