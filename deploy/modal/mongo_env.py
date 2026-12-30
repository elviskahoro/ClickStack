"""MONGO_URI resolution for Modal (testable without importing modal)."""


def validate_mongo_uri(uri: str) -> None:
    """Reject values that make Mongoose fail with an opaque MongoParseError."""
    trimmed = uri.strip()
    if not trimmed:
        raise RuntimeError(
            "MONGO_URI is empty; set it in the clickstack Modal secret "
            "(see deploy/modal/README.md)"
        )
    if "{ADDR}" in trimmed:
        raise RuntimeError(
            "MONGO_URI still contains {ADDR}; DumboDB address substitution failed. "
            "Wake DumboDB (modal run deploy/modal/app.py::wake) and ensure the secret "
            "uses mongodb://root:<pw>@{ADDR}/hyperdx?..."
        )
    if not trimmed.startswith(("mongodb://", "mongodb+srv://")):
        preview = trimmed if len(trimmed) <= 60 else f"{trimmed[:57]}..."
        raise RuntimeError(
            "MONGO_URI must start with mongodb:// or mongodb+srv:// "
            f"(got {preview!r}). Tunnel host:port alone is not valid."
        )


def resolve_mongo_uri(template: str, dumbodb_address: str | None) -> str:
    """Substitute {ADDR} when present and validate the final connection string."""
    uri = template
    if "{ADDR}" in uri:
        if not dumbodb_address:
            raise RuntimeError("DumboDB address unavailable")
        uri = uri.replace("{ADDR}", dumbodb_address)
    validate_mongo_uri(uri)
    return uri