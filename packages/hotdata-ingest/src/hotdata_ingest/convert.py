"""OTLP (JSON-shaped dicts) -> rows for ClickStack's OTel tables.

Input is the OTLP/JSON encoding. Protobuf payloads are converted to the same
shape by `from_protobuf` first.
"""

from __future__ import annotations

import base64
from typing import Any

_SPAN_KIND = {
    0: "Unspecified",
    1: "Internal",
    2: "Server",
    3: "Client",
    4: "Producer",
    5: "Consumer",
}
_STATUS = {0: "Unset", 1: "Ok", 2: "Error"}
_ENUM_NAMES = {
    "SPAN_KIND_INTERNAL": 1,
    "SPAN_KIND_SERVER": 2,
    "SPAN_KIND_CLIENT": 3,
    "SPAN_KIND_PRODUCER": 4,
    "SPAN_KIND_CONSUMER": 5,
    "STATUS_CODE_OK": 1,
    "STATUS_CODE_ERROR": 2,
}


def _enum(v: Any) -> int:
    if isinstance(v, str):
        return _ENUM_NAMES.get(v, int(v) if v.isdigit() else 0)
    return int(v or 0)


def any_value(v: dict[str, Any] | None) -> str:
    """Render an OTLP AnyValue as the string ClickStack stores."""
    if not v:
        return ""
    for key in ("stringValue", "boolValue", "intValue", "doubleValue", "bytesValue"):
        if key in v:
            val = v[key]
            if isinstance(val, bool):
                return "true" if val else "false"
            return str(val)
    if "arrayValue" in v:
        return "[" + ",".join(any_value(x) for x in v["arrayValue"].get("values", [])) + "]"
    if "kvlistValue" in v:
        return "{" + ",".join(
            f"{kv['key']}:{any_value(kv.get('value'))}"
            for kv in v["kvlistValue"].get("values", [])
        ) + "}"
    return ""


def attrs(items: list[dict[str, Any]] | None) -> list[tuple[str, str]]:
    return [(kv["key"], any_value(kv.get("value"))) for kv in items or []]


def _service(resource_attrs: list[tuple[str, str]]) -> str:
    return next((v for k, v in resource_attrs if k == "service.name"), "")


def _ns(v: Any) -> int:
    return int(v or 0)


def _hex(v: Any) -> str:
    return v if isinstance(v, str) else ""


def items(kv: list[tuple[str, str]]) -> list[str]:
    """ClickStack's `*AttributeItems`: `key=value` strings."""
    return [f"{k}={v}" for k, v in kv]


def _get(kv: list[tuple[str, str]], key: str) -> str:
    return next((v for k, v in kv if k == key), "")


def _with_log_computed(row: dict[str, Any]) -> dict[str, Any]:
    from .schema import LOGS_MATERIALIZED_RESOURCE_KEYS

    r = row["ResourceAttributes"]
    for key in LOGS_MATERIALIZED_RESOURCE_KEYS:
        row[f"__hdx_materialized_{key}"] = _get(r, key)
    row["__hdx_materialized_session.id"] = _get(row["LogAttributes"], "session.id")
    row["__hdx_materialized_rum.sessionId"] = _get(r, "rum.sessionId")
    row["ResourceAttributeItems"] = items(r)
    row["ScopeAttributeItems"] = items(row["ScopeAttributes"])
    row["LogAttributeItems"] = items(row["LogAttributes"])
    return row


def is_session_event(row: dict[str, Any]) -> bool:
    """rrweb session-replay events go to hyperdx_sessions (same rule as the collector config)."""
    return any(k == "rr-web.event" for k, _ in row["LogAttributes"])


def logs_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for rl in payload.get("resourceLogs", []):
        res = rl.get("resource", {})
        rattrs = attrs(res.get("attributes"))
        for sl in rl.get("scopeLogs", []):
            scope = sl.get("scope", {})
            for lr in sl.get("logRecords", []):
                ts = _ns(lr.get("timeUnixNano")) or _ns(lr.get("observedTimeUnixNano"))
                out.append(
                    {
                        "Timestamp": ts,
                        "TraceId": _hex(lr.get("traceId")),
                        "SpanId": _hex(lr.get("spanId")),
                        "TraceFlags": int(lr.get("flags", 0)),
                        "SeverityText": lr.get("severityText", ""),
                        "SeverityNumber": _enum(lr.get("severityNumber")),
                        "ServiceName": _service(rattrs),
                        "Body": any_value(lr.get("body")),
                        "ResourceSchemaUrl": rl.get("schemaUrl", ""),
                        "ResourceAttributes": rattrs,
                        "ScopeSchemaUrl": sl.get("schemaUrl", ""),
                        "ScopeName": scope.get("name", ""),
                        "ScopeVersion": scope.get("version", ""),
                        "ScopeAttributes": attrs(scope.get("attributes")),
                        "LogAttributes": attrs(lr.get("attributes")),
                        "EventName": lr.get("eventName", ""),
                    }
                )
    for row in out:
        _with_log_computed(row)
        row["TimestampTime"] = row["Timestamp"] // 1000  # microseconds
    return out


def traces_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for rs in payload.get("resourceSpans", []):
        rattrs = attrs(rs.get("resource", {}).get("attributes"))
        for ss in rs.get("scopeSpans", []):
            scope = ss.get("scope", {})
            for sp in ss.get("spans", []):
                start = _ns(sp.get("startTimeUnixNano"))
                end = _ns(sp.get("endTimeUnixNano"))
                events = sp.get("events", [])
                links = sp.get("links", [])
                status = sp.get("status", {})
                out.append(
                    {
                        "Timestamp": start,
                        "TraceId": _hex(sp.get("traceId")),
                        "SpanId": _hex(sp.get("spanId")),
                        "ParentSpanId": _hex(sp.get("parentSpanId")),
                        "TraceState": sp.get("traceState", ""),
                        "SpanName": sp.get("name", ""),
                        "SpanKind": _SPAN_KIND.get(_enum(sp.get("kind")), "Unspecified"),
                        "ServiceName": _service(rattrs),
                        "ResourceAttributes": rattrs,
                        "ScopeName": scope.get("name", ""),
                        "ScopeVersion": scope.get("version", ""),
                        "SpanAttributes": attrs(sp.get("attributes")),
                        "Duration": max(end - start, 0),
                        "StatusCode": _STATUS.get(_enum(status.get("code")), "Unset"),
                        "StatusMessage": status.get("message", ""),
                        "Events.Timestamp": [_ns(e.get("timeUnixNano")) for e in events],
                        "Events.Name": [e.get("name", "") for e in events],
                        "Events.Attributes": [attrs(e.get("attributes")) for e in events],
                        "Links.TraceId": [_hex(x.get("traceId")) for x in links],
                        "Links.SpanId": [_hex(x.get("spanId")) for x in links],
                        "Links.TraceState": [x.get("traceState", "") for x in links],
                        "Links.Attributes": [attrs(x.get("attributes")) for x in links],
                    }
                )
                row = out[-1]
                span_attrs = row["SpanAttributes"]
                row["__hdx_materialized_rum.sessionId"] = _get(rattrs, "rum.sessionId")
                try:
                    rate = int(_get(span_attrs, "SampleRate") or 0)
                except ValueError:
                    rate = 0
                row["SampleRate"] = max(rate, 1)
                row["ResourceAttributeItems"] = items(rattrs)
                row["SpanAttributeItems"] = items(span_attrs)
    return out


def metrics_rows(payload: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Gauge, sum and histogram data points; exponential histograms and summaries are dropped."""
    gauge: list[dict[str, Any]] = []
    total: list[dict[str, Any]] = []
    hist: list[dict[str, Any]] = []
    for rm in payload.get("resourceMetrics", []):
        rattrs = attrs(rm.get("resource", {}).get("attributes"))
        for sm in rm.get("scopeMetrics", []):
            scope = sm.get("scope", {})
            for m in sm.get("metrics", []):
                kind = next((k for k in ("gauge", "sum", "histogram") if k in m), None)
                if kind is None:
                    continue
                body = m[kind]
                for dp in body.get("dataPoints", []):
                    value = dp.get("asDouble", dp.get("asInt", 0)) if kind != "histogram" else 0
                    row = {
                        "ResourceAttributes": rattrs,
                        "ResourceSchemaUrl": rm.get("schemaUrl", ""),
                        "ScopeName": scope.get("name", ""),
                        "ScopeVersion": scope.get("version", ""),
                        "ScopeAttributes": attrs(scope.get("attributes")),
                        "ScopeDroppedAttrCount": int(scope.get("droppedAttributesCount", 0)),
                        "ScopeSchemaUrl": sm.get("schemaUrl", ""),
                        "ServiceName": _service(rattrs),
                        "MetricName": m.get("name", ""),
                        "MetricDescription": m.get("description", ""),
                        "MetricUnit": m.get("unit", ""),
                        "Attributes": attrs(dp.get("attributes")),
                        "StartTimeUnix": _ns(dp.get("startTimeUnixNano")),
                        "TimeUnix": _ns(dp.get("timeUnixNano")),
                        "Value": float(value),
                        "Flags": int(dp.get("flags", 0)),
                        "Exemplars.FilteredAttributes": [],
                        "Exemplars.TimeUnix": [],
                        "Exemplars.Value": [],
                        "Exemplars.SpanId": [],
                        "Exemplars.TraceId": [],
                    }
                    if kind == "histogram":
                        del row["Value"]
                        row.update(
                            {
                                "Count": int(dp.get("count", 0)),
                                "Sum": float(dp.get("sum", 0.0)),
                                "BucketCounts": [int(x) for x in dp.get("bucketCounts", [])],
                                "ExplicitBounds": [float(x) for x in dp.get("explicitBounds", [])],
                                "Min": float(dp.get("min", 0.0)),
                                "Max": float(dp.get("max", 0.0)),
                                "AggregationTemporality": _enum(body.get("aggregationTemporality")),
                            }
                        )
                        hist.append(row)
                    elif kind == "sum":
                        row["AggregationTemporality"] = _enum(body.get("aggregationTemporality"))
                        row["IsMonotonic"] = bool(body.get("isMonotonic", False))
                        total.append(row)
                    else:
                        gauge.append(row)
    return {
        "otel_metrics_gauge": gauge,
        "otel_metrics_sum": total,
        "otel_metrics_histogram": hist,
    }


def from_protobuf(kind: str, body: bytes) -> dict[str, Any]:
    """Decode an OTLP protobuf request into the OTLP/JSON dict shape."""
    from google.protobuf.json_format import MessageToDict
    from opentelemetry.proto.collector.logs.v1.logs_service_pb2 import (
        ExportLogsServiceRequest,
    )
    from opentelemetry.proto.collector.metrics.v1.metrics_service_pb2 import (
        ExportMetricsServiceRequest,
    )
    from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (
        ExportTraceServiceRequest,
    )

    cls = {
        "logs": ExportLogsServiceRequest,
        "traces": ExportTraceServiceRequest,
        "metrics": ExportMetricsServiceRequest,
    }[kind]
    msg = cls()
    msg.ParseFromString(body)
    data = MessageToDict(msg, use_integers_for_enums=True)
    _ids_to_hex(data)
    return data


def _ids_to_hex(node: Any) -> None:
    """proto3 JSON base64-encodes bytes; OTLP/JSON wants hex ids."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k in ("traceId", "spanId", "parentSpanId") and isinstance(v, str):
                node[k] = base64.b64decode(v).hex()
            else:
                _ids_to_hex(v)
    elif isinstance(node, list):
        for v in node:
            _ids_to_hex(v)
