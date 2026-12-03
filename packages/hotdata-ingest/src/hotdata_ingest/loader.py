"""Batches rows per table and appends them to Hotdata as Parquet loads."""

from __future__ import annotations

import io
import logging
import re
import threading
import time
from collections.abc import Callable
from typing import Any, Protocol

import pyarrow as pa
import pyarrow.parquet as pq

from .schema import TABLES

log = logging.getLogger("hotdata_ingest")
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def to_parquet(schema: pa.Schema, rows: list[dict[str, Any]]) -> bytes:
    table = pa.Table.from_pylist(rows, schema=schema)
    buf = io.BytesIO()
    pq.write_table(table, buf)
    return buf.getvalue()


class Sink(Protocol):
    def ensure_table(self, name: str, schema: pa.Schema) -> None: ...
    def append(self, name: str, parquet: bytes) -> None: ...


class HotdataSink:
    """Uploads Parquet to object storage, then loads it into a managed table."""

    def __init__(
        self,
        *,
        api_key: str,
        workspace_id: str,
        database_id: str,
        schema: str = "default",
        host: str | None = None,
    ) -> None:
        import hotdata

        cfg = hotdata.Configuration(
            api_key=api_key, workspace_id=workspace_id, **({"host": host} if host else {})
        )
        self._client = hotdata.ApiClient(cfg)
        self._uploads = hotdata.UploadsApi(self._client)
        self._databases = hotdata.DatabasesApi(self._client)
        self._query = hotdata.QueryApi(self._client)
        self._hotdata = hotdata
        self.database_id = database_id
        # Interpolated into SQL below, so only plain identifiers are allowed.
        if not _IDENT.fullmatch(schema):
            raise ValueError(f"invalid schema name: {schema!r}")
        self.schema = schema

    def _load(self, name: str, parquet: bytes, mode: str) -> None:
        up = self._uploads.upload_file(parquet, content_type="application/vnd.apache.parquet")
        req = self._hotdata.LoadManagedTableRequest(
            upload_id=up.upload_id, format="parquet", mode=mode
        )
        self._databases.load_database_table(self.database_id, self.schema, name, req)

    def _exists(self, name: str) -> bool:
        if not _IDENT.fullmatch(name):
            raise ValueError(f"invalid table name: {name!r}")
        res = self._query.query(
            self._hotdata.QueryRequest(
                sql=(
                    "SELECT 1 FROM information_schema.tables WHERE table_schema = "
                    f"'{self.schema}' AND table_name = '{name}'"
                )
            ),
            x_database_id=self.database_id,
        )
        return bool(getattr(res, "rows", None))

    def ensure_table(self, name: str, schema: pa.Schema) -> None:
        # The first load into a table must be `replace`; an empty file creates
        # the table with the right column types (including Map).
        if not self._exists(name):
            self._load(name, to_parquet(schema, []), "replace")

    def append(self, name: str, parquet: bytes) -> None:
        self._load(name, parquet, "append")


class Batcher:
    """Thread-safe row buffers flushed by size or age."""

    def __init__(
        self,
        sink: Sink,
        *,
        max_rows: int = 10_000,
        max_age_s: float = 5.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.sink = sink
        self.max_rows = max_rows
        self.max_age_s = max_age_s
        self._clock = clock
        self._lock = threading.Lock()
        self._rows: dict[str, list[dict[str, Any]]] = {t: [] for t in TABLES}
        self._since: dict[str, float] = {}
        self._ready: set[str] = set()

    def add(self, table: str, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        with self._lock:
            buf = self._rows[table]
            if not buf:
                self._since[table] = self._clock()
            buf.extend(rows)
            full = len(buf) >= self.max_rows
        if full:
            self.flush(table)

    def due(self) -> list[str]:
        now = self._clock()
        with self._lock:
            return [
                t
                for t, rows in self._rows.items()
                if rows and now - self._since.get(t, now) >= self.max_age_s
            ]

    def flush(self, table: str) -> int:
        with self._lock:
            rows, self._rows[table] = self._rows[table], []
        if not rows:
            return 0
        try:
            if table not in self._ready:
                self.sink.ensure_table(table, TABLES[table])
                self._ready.add(table)
            self.sink.append(table, to_parquet(TABLES[table], rows))
        except Exception:
            # Put the rows back so the next flush retries them.
            with self._lock:
                self._rows[table][:0] = rows
            log.exception("flush of %s failed; %d rows kept for retry", table, len(rows))
            raise
        return len(rows)

    def flush_all(self) -> None:
        for table in list(TABLES):
            try:
                self.flush(table)
            except Exception:
                pass
