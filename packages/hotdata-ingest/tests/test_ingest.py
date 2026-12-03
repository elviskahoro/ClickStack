import json

import pyarrow.parquet as pq
import io

from hotdata_ingest import convert
from hotdata_ingest.loader import Batcher, to_parquet
from hotdata_ingest.schema import TABLES
from hotdata_ingest.server import handle

LOGS = {
    "resourceLogs": [
        {
            "resource": {
                "attributes": [
                    {"key": "service.name", "value": {"stringValue": "api"}},
                    {"key": "k8s.pod.name", "value": {"stringValue": "api-1"}},
                ]
            },
            "scopeLogs": [
                {
                    "scope": {"name": "lib", "version": "1"},
                    "logRecords": [
                        {
                            "timeUnixNano": "1796292000000000000",
                            "severityNumber": 17,
                            "severityText": "error",
                            "body": {"stringValue": "Connection refused"},
                            "traceId": "0123456789abcdef0123456789abcdef",
                            "spanId": "0123456789abcdef",
                            "attributes": [
                                {"key": "http.status", "value": {"intValue": "500"}}
                            ],
                        }
                    ],
                }
            ],
        }
    ]
}

TRACES = {
    "resourceSpans": [
        {
            "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "web"}}]},
            "scopeSpans": [
                {
                    "spans": [
                        {
                            "traceId": "aa",
                            "spanId": "bb",
                            "parentSpanId": "",
                            "name": "GET /",
                            "kind": 2,
                            "startTimeUnixNano": "1000",
                            "endTimeUnixNano": "4000",
                            "status": {"code": 2, "message": "boom"},
                            "events": [{"timeUnixNano": "2000", "name": "ex"}],
                        }
                    ]
                }
            ],
        }
    ]
}

METRICS = {
    "resourceMetrics": [
        {
            "resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "db"}}]},
            "scopeMetrics": [
                {
                    "metrics": [
                        {"name": "g", "gauge": {"dataPoints": [{"timeUnixNano": "5", "asDouble": 1.5}]}},
                        {
                            "name": "s",
                            "sum": {
                                "aggregationTemporality": 2,
                                "isMonotonic": True,
                                "dataPoints": [{"timeUnixNano": "6", "asInt": "7"}],
                            },
                        },
                        {"name": "h", "histogram": {"dataPoints": []}},
                    ]
                }
            ],
        }
    ]
}


def test_logs_row_matches_clickstack_conventions():
    (row,) = convert.logs_rows(LOGS)
    assert row["ServiceName"] == "api"
    assert row["Body"] == "Connection refused"
    assert row["SeverityNumber"] == 17
    assert dict(row["LogAttributes"]) == {"http.status": "500"}
    assert dict(row["ResourceAttributes"])["k8s.pod.name"] == "api-1"


def test_traces_row_duration_status_and_events():
    (row,) = convert.traces_rows(TRACES)
    assert row["SpanKind"] == "Server"
    assert row["StatusCode"] == "Error"
    assert row["Duration"] == 3000
    assert row["Events.Name"] == ["ex"]


def test_metrics_split_gauge_and_sum_and_drop_histograms():
    rows = convert.metrics_rows(METRICS)
    assert [r["MetricName"] for r in rows["otel_metrics_gauge"]] == ["g"]
    (s,) = rows["otel_metrics_sum"]
    assert s["Value"] == 7.0 and s["IsMonotonic"] is True and s["AggregationTemporality"] == 2


def test_parquet_round_trip_keeps_map_columns():
    (row,) = convert.logs_rows(LOGS)
    table = pq.read_table(io.BytesIO(to_parquet(TABLES["otel_logs"], [row])))
    assert table.schema.field("LogAttributes").type == TABLES["otel_logs"].field("LogAttributes").type
    assert table.num_rows == 1


class FakeSink:
    def __init__(self):
        self.created, self.loads, self.fail = [], [], False

    def ensure_table(self, name, schema):
        self.created.append(name)

    def append(self, name, parquet):
        if self.fail:
            raise RuntimeError("down")
        self.loads.append((name, pq.read_table(io.BytesIO(parquet)).num_rows))


def test_batcher_flushes_on_size_and_creates_table_once():
    sink = FakeSink()
    b = Batcher(sink, max_rows=2)
    rows = convert.logs_rows(LOGS)
    b.add("otel_logs", rows)
    assert sink.loads == []
    b.add("otel_logs", rows)
    b.add("otel_logs", rows * 2)
    assert sink.loads == [("otel_logs", 2), ("otel_logs", 3)] or sink.loads[0] == ("otel_logs", 2)
    assert sink.created == ["otel_logs"]


def test_batcher_keeps_rows_when_flush_fails_and_retries():
    sink = FakeSink()
    sink.fail = True
    b = Batcher(sink, max_rows=100)
    b.add("otel_logs", convert.logs_rows(LOGS))
    try:
        b.flush("otel_logs")
        raise AssertionError("expected failure")
    except RuntimeError:
        pass
    sink.fail = False
    assert b.flush("otel_logs") == 1
    assert sink.loads == [("otel_logs", 1)]


def test_handle_json_routes_and_errors():
    sink = FakeSink()
    b = Batcher(sink, max_rows=1)
    assert handle(b, "/v1/logs", "application/json", json.dumps(LOGS).encode())[0] == 200
    assert sink.loads == [("otel_logs", 1)]
    assert handle(b, "/v1/nope", "application/json", b"{}")[0] == 404
    assert handle(b, "/v1/logs", "text/plain", b"x")[0] == 415
    assert handle(b, "/v1/logs", "application/json", b"not json")[0] == 400
    sink.fail = True
    assert handle(b, "/v1/logs", "application/json", json.dumps(LOGS).encode())[0] == 503


def test_protobuf_ids_become_hex():
    from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

    req = ExportTraceServiceRequest()
    span = req.resource_spans.add().scope_spans.add().spans.add()
    span.trace_id = bytes.fromhex("0123456789abcdef0123456789abcdef")
    span.span_id = bytes.fromhex("0123456789abcdef")
    span.name = "x"
    span.kind = 3
    (row,) = convert.traces_rows(convert.from_protobuf("traces", req.SerializeToString()))
    assert row["TraceId"] == "0123456789abcdef0123456789abcdef"
    assert row["SpanKind"] == "Client"


def test_bearer_auth_rejects_missing_and_wrong_tokens():
    from hotdata_ingest.server import authorized

    assert authorized("t", "Bearer t")
    assert not authorized("t", "Bearer x")
    assert not authorized("t", "")


def test_logs_get_clickstack_computed_columns():
    (row,) = convert.logs_rows(LOGS)
    assert row["LogAttributeItems"] == ["http.status=500"]
    assert "k8s.pod.name=api-1" in row["ResourceAttributeItems"]
    assert row["__hdx_materialized_k8s.pod.name"] == "api-1"
    assert row["__hdx_materialized_k8s.node.name"] == ""
    table = pq.read_table(io.BytesIO(to_parquet(TABLES["otel_logs"], [row])))
    assert table.column("LogAttributeItems").to_pylist() == [["http.status=500"]]


def test_traces_get_items_and_sample_rate():
    (row,) = convert.traces_rows(TRACES)
    assert row["ResourceAttributeItems"] == ["service.name=web"]
    assert row["SampleRate"] == 1


def test_histograms_are_kept():
    payload = {
        "resourceMetrics": [
            {
                "scopeMetrics": [
                    {
                        "metrics": [
                            {
                                "name": "latency",
                                "histogram": {
                                    "aggregationTemporality": 2,
                                    "dataPoints": [
                                        {
                                            "timeUnixNano": "9",
                                            "count": "3",
                                            "sum": 6.0,
                                            "bucketCounts": ["1", "2"],
                                            "explicitBounds": [5.0],
                                            "min": 1.0,
                                            "max": 3.0,
                                        }
                                    ],
                                },
                            }
                        ]
                    }
                ]
            }
        ]
    }
    (row,) = convert.metrics_rows(payload)["otel_metrics_histogram"]
    assert row["Count"] == 3 and row["BucketCounts"] == [1, 2] and row["ExplicitBounds"] == [5.0]
    assert "Value" not in row
    table = pq.read_table(io.BytesIO(to_parquet(TABLES["otel_metrics_histogram"], [row])))
    assert table.num_rows == 1


def test_rrweb_events_route_to_sessions():
    payload = json.loads(json.dumps(LOGS))
    rec = payload["resourceLogs"][0]["scopeLogs"][0]["logRecords"][0]
    rec["attributes"].append({"key": "rr-web.event", "value": {"stringValue": "full-snapshot"}})
    sink = FakeSink()
    b = Batcher(sink, max_rows=1)
    assert handle(b, "/v1/logs", "application/json", json.dumps(payload).encode())[0] == 200
    assert sink.loads == [("hyperdx_sessions", 1)]
