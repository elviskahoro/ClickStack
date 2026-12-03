"""Arrow schemas matching ClickStack's OTel tables (docker/otel-collector/schema/seed).

Attribute columns are real Map(String, String) columns: Hotdata accepts them
through Parquet loads, which is the only path that can create them.
"""

from __future__ import annotations

import pyarrow as pa

STR = pa.string()
MAP = pa.map_(pa.string(), pa.string())
TS_NS = pa.timestamp("ns")
TS_S = pa.timestamp("us")


def _s(*names: str) -> list[pa.Field]:
    return [pa.field(n, STR) for n in names]


LOGS = pa.schema(
    [
        pa.field("Timestamp", TS_NS),
        *_s("TraceId", "SpanId"),
        pa.field("TraceFlags", pa.int64()),
        *_s("SeverityText"),
        pa.field("SeverityNumber", pa.int64()),
        *_s("ServiceName", "Body", "ResourceSchemaUrl"),
        pa.field("ResourceAttributes", MAP),
        *_s("ScopeSchemaUrl", "ScopeName", "ScopeVersion"),
        pa.field("ScopeAttributes", MAP),
        pa.field("LogAttributes", MAP),
        *_s("EventName"),
    ]
)

TRACES = pa.schema(
    [
        pa.field("Timestamp", TS_NS),
        *_s(
            "TraceId",
            "SpanId",
            "ParentSpanId",
            "TraceState",
            "SpanName",
            "SpanKind",
            "ServiceName",
        ),
        pa.field("ResourceAttributes", MAP),
        *_s("ScopeName", "ScopeVersion"),
        pa.field("SpanAttributes", MAP),
        pa.field("Duration", pa.int64()),
        *_s("StatusCode", "StatusMessage"),
        pa.field("Events.Timestamp", pa.list_(TS_NS)),
        pa.field("Events.Name", pa.list_(STR)),
        pa.field("Events.Attributes", pa.list_(MAP)),
        pa.field("Links.TraceId", pa.list_(STR)),
        pa.field("Links.SpanId", pa.list_(STR)),
        pa.field("Links.TraceState", pa.list_(STR)),
        pa.field("Links.Attributes", pa.list_(MAP)),
    ]
)


def _metric_fields(extra: list[pa.Field]) -> list[pa.Field]:
    return [
        pa.field("ResourceAttributes", MAP),
        *_s("ResourceSchemaUrl", "ScopeName", "ScopeVersion"),
        pa.field("ScopeAttributes", MAP),
        pa.field("ScopeDroppedAttrCount", pa.int64()),
        *_s("ScopeSchemaUrl", "ServiceName", "MetricName", "MetricDescription", "MetricUnit"),
        pa.field("Attributes", MAP),
        pa.field("StartTimeUnix", TS_NS),
        pa.field("TimeUnix", TS_NS),
        pa.field("Value", pa.float64()),
        pa.field("Flags", pa.int64()),
        pa.field("Exemplars.FilteredAttributes", pa.list_(MAP)),
        pa.field("Exemplars.TimeUnix", pa.list_(TS_NS)),
        pa.field("Exemplars.Value", pa.list_(pa.float64())),
        pa.field("Exemplars.SpanId", pa.list_(STR)),
        pa.field("Exemplars.TraceId", pa.list_(STR)),
        *extra,
    ]


METRICS_GAUGE = pa.schema(_metric_fields([]))
METRICS_SUM = pa.schema(
    _metric_fields(
        [
            pa.field("AggregationTemporality", pa.int64()),
            pa.field("IsMonotonic", pa.bool_()),
        ]
    )
)

TABLES: dict[str, pa.Schema] = {
    "otel_logs": LOGS,
    "otel_traces": TRACES,
    "otel_metrics_gauge": METRICS_GAUGE,
    "otel_metrics_sum": METRICS_SUM,
}
