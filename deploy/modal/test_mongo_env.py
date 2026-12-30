import pytest

from mongo_env import resolve_mongo_uri, validate_mongo_uri

TEMPLATE = (
    "mongodb://root:secret@{ADDR}/hyperdx"
    "?tls=true&tlsCAFile=/tmp/mongo-ca.pem&authSource=admin"
)


def test_resolve_substitutes_addr():
    assert resolve_mongo_uri(TEMPLATE, "t.example.modal.host:12345") == (
        "mongodb://root:secret@t.example.modal.host:12345/hyperdx"
        "?tls=true&tlsCAFile=/tmp/mongo-ca.pem&authSource=admin"
    )


def test_resolve_without_placeholder_validates_static_uri():
    static = "mongodb://localhost:27017/hyperdx"
    assert resolve_mongo_uri(static, None) == static


def test_resolve_missing_addr_raises():
    with pytest.raises(RuntimeError, match="DumboDB address unavailable"):
        resolve_mongo_uri(TEMPLATE, None)


def test_validate_rejects_empty():
    with pytest.raises(RuntimeError, match="empty"):
        validate_mongo_uri("")


def test_validate_rejects_unresolved_placeholder():
    with pytest.raises(RuntimeError, match=r"\{ADDR\}"):
        validate_mongo_uri(TEMPLATE)


def test_validate_rejects_bare_tunnel_host():
    with pytest.raises(RuntimeError, match="mongodb://"):
        validate_mongo_uri("t.modal.host:27017")