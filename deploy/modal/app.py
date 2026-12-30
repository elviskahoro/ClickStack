"""ClickStack on Modal: an alternative to the Vercel deployment (same env vars).

    modal secret create clickstack MONGO_URI=... EXPRESS_SESSION_SECRET=... (see README.md)
    modal deploy deploy/modal/app.py

Run from the repo root. Nothing here is imported by the Vercel deployment.
"""

import subprocess
from pathlib import Path

import modal

from mongo_env import resolve_mongo_uri

ROOT = Path(__file__).resolve().parent.parent.parent
IGNORE = ["**/node_modules", "**/.next", "**/build", "**/dist", ".git", ".context", "**/__pycache__"]

app = modal.App("clickstack")
secret = modal.Secret.from_name("clickstack")
dumbodb_secret = modal.Secret.from_name("clickstack-dumbodb")
dumbodb_data = modal.Volume.from_name("clickstack-dumbodb-data", create_if_missing=True)
# DumboDB publishes its tunnel host:port here on every start; MONGO_URI in the
# secret carries a literal {ADDR} placeholder that resolve_env() fills in.
address_dict = modal.Dict.from_name("clickstack-dumbodb-address", create_if_missing=True)


def _dumbodb_address() -> str | None:
    """Wake the deployed DumboDB class and return its tunnel host:port.

    A scaled-to-zero container leaves a stale address in the Dict; calling
    address_() cold-starts enter() and re-publishes a live tunnel.
    """
    try:
        return modal.Cls.from_name("clickstack", "DumboDB")().address_.remote()
    except Exception as e:  # noqa: BLE001 - wake is best-effort before Dict fallback
        print(f"DumboDB wake failed ({e}); falling back to Dict address", flush=True)
    try:
        return address_dict.get("address")
    except Exception:  # noqa: BLE001
        return None


def resolve_env() -> dict:
    import os

    env = dict(os.environ)
    template = env.get("MONGO_URI", "")
    addr = _dumbodb_address() if "{ADDR}" in template else None
    env["MONGO_URI"] = resolve_mongo_uri(template, addr)
    return env

def _exit_when_dumbodb_moves(env: dict, interval_s: float = 10.0) -> None:
    """Restart this container when DumboDB's tunnel address changes.

    MONGO_URI is fixed at process start. A redeploy restarts DumboDB on a new
    port, and a `web` container that started earlier would keep retrying the old
    one and answer 503 until it scaled down.
    """
    import os
    import threading
    import time

    if "{ADDR}" not in os.environ.get("MONGO_URI", ""):
        return
    used = env["MONGO_URI"]

    def watch() -> None:
        while True:
            time.sleep(interval_s)
            try:
                if resolve_env()["MONGO_URI"] != used:
                    print("DumboDB address changed; exiting so Modal starts a fresh container")
                    os._exit(0)
            except Exception as e:  # a Dict blip must not kill a healthy container
                print(f"address watch failed: {e}")

    threading.Thread(target=watch, daemon=True).start()


# Same build steps as vercel.json, with the API inlined into the Next server.
node_image = (
    modal.Image.from_registry("node:22-bookworm-slim", add_python="3.14")
    .apt_install("git", "python3", "make", "g++")
    .run_commands("corepack enable")
    .add_local_dir(ROOT, "/repo", copy=True, ignore=IGNORE)
    .workdir("/repo")
    .run_commands(
        "yarn install --immutable",
        "yarn workspace @hyperdx/common-utils build",
        "yarn workspace @hyperdx/api build:vercel",
        "HDX_PREVIEW_INLINE_API=true yarn workspace @hyperdx/app build",
    )
    # Modal mounts app.py at /root in containers; sibling imports must live there too.
    .add_local_file(ROOT / "deploy/modal/mongo_env.py", "/root/mongo_env.py", copy=True)
    .env({"HDX_PREVIEW_INLINE_API": "true", "NODE_ENV": "production",
          "NODE_OPTIONS": "--experimental-require-module"})
)

ingest_image = (
    modal.Image.debian_slim(python_version="3.14")
    .pip_install_from_requirements(str(ROOT / "requirements.txt"))
    .pip_install("fastapi[standard]")
    .add_local_file(ROOT / "deploy/modal/mongo_env.py", "/root/mongo_env.py", copy=True)
    .add_local_dir(ROOT / "packages/hotdata-ingest/src", "/app/hotdata-ingest/src")
)

dumbodb_image = (
    modal.Image.from_registry("dolthub/dumbodb:0.9.2", add_python="3.14")
    .add_local_file(ROOT / "deploy/modal/mongo_env.py", "/root/mongo_env.py", copy=True)
    .add_local_file(
        ROOT / "deploy/dumbodb/entrypoint.sh",
        "/usr/local/bin/clickstack-dumbodb-entrypoint.sh",
        copy=True,
    )
    .run_commands("chmod +x /usr/local/bin/clickstack-dumbodb-entrypoint.sh")
    .entrypoint([])
)


@app.function(image=node_image, secrets=[secret], min_containers=0, timeout=300,
              scaledown_window=300)
@modal.concurrent(max_inputs=20)
@modal.web_server(3000, startup_timeout=120)
def web():
    """Next.js app + inlined Express API (UI, /api/*)."""
    env = resolve_env()
    subprocess.Popen(
        ["yarn", "workspace", "@hyperdx/app", "next", "start", "-p", "3000", "-H", "0.0.0.0"],
        cwd="/repo",
        env=env,
    )
    _exit_when_dumbodb_moves(env)


@app.function(image=ingest_image, secrets=[secret], scaledown_window=60)
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def ingest():
    """OTLP/HTTP receiver: POST /v1/{logs,traces,metrics}."""
    import os
    import sys
    import zlib

    from fastapi import FastAPI, Request, Response

    sys.path.insert(0, "/app/hotdata-ingest/src")
    from hotdata_ingest.loader import Batcher, HotdataSink
    from hotdata_ingest.server import authorized, handle

    max_body = 32 * 1024 * 1024
    batcher: Batcher | None = None

    def get_batcher() -> Batcher:
        nonlocal batcher
        if batcher is None:
            sink = HotdataSink(
                api_key=os.environ["HOTDATA_API_KEY"],
                workspace_id=os.environ["HOTDATA_WORKSPACE"],
                database_id=os.environ["HOTDATA_DATABASE"],
                schema=os.environ.get("HOTDATA_SCHEMA", "default"),
                host=os.environ.get("HOTDATA_API_URL"),
            )
            # Containers can be torn down at any time: flush every request.
            batcher = Batcher(sink, max_rows=1)
        return batcher

    api = FastAPI()

    @api.post("/v1/{signal}")
    async def receive(signal: str, request: Request) -> Response:
        token = os.environ.get("INGEST_TOKEN", "")
        if not token or not authorized(token, request.headers.get("authorization", "")):
            return Response('{"error":"unauthorized"}', 401, media_type="application/json")
        if signal not in ("logs", "traces", "metrics"):
            return Response('{"error":"not found"}', 404, media_type="application/json")
        body = await request.body()
        if len(body) > max_body:
            return Response('{"error":"payload too large"}', 413, media_type="application/json")
        if request.headers.get("content-encoding") == "gzip":
            # Cap the *decompressed* size too: a small gzip body can expand a lot.
            d = zlib.decompressobj(wbits=31)
            try:
                body = d.decompress(body, max_body)
            except zlib.error:
                return Response('{"error":"bad gzip"}', 400, media_type="application/json")
            if d.unconsumed_tail:
                return Response('{"error":"payload too large"}', 413, media_type="application/json")
        code, out = handle(get_batcher(), f"/v1/{signal}",
                           request.headers.get("content-type", ""), body)
        return Response(out, code, media_type="application/json")

    return api


def _run_task(name: str) -> None:
    script = ("require('/repo/packages/api/build/serverlessTask.js')"
              f".runServerlessTask('{name}').then(r=>{{console.log(r);process.exit(0)}},"
              "e=>{console.error(e);process.exit(1)})")
    import time

    attempts, backoff_s = 4, 15
    transient = ("MongooseServerSelectionError", "MongoNetworkError", "ECONNRESET")
    for attempt in range(1, attempts + 1):
        # Re-resolve each attempt: a DumboDB restart publishes a new tunnel address.
        # Capture output so the failure email carries Node's error, not just an exit code.
        proc = subprocess.run(["node", "-e", script], cwd="/repo", capture_output=True,
                              text=True, env=resolve_env())
        print(proc.stdout, end="")
        if proc.returncode == 0:
            return
        print(proc.stderr, end="")
        # DumboDB's tunnel is refused or reset while it restarts (deploys); retry only that.
        if attempt < attempts and any(t in proc.stderr for t in transient):
            time.sleep(backoff_s)
            continue
        tail = proc.stderr.strip()[-2000:]
        raise RuntimeError(f"{name} exited {proc.returncode}: {tail}")


# The interval is the alert lookback window; keep it in step with the app's
# alert schedule. Modal has no daily-cron limit, so per-minute is fine.
@app.function(image=node_image, secrets=[secret], timeout=300, schedule=modal.Cron("* * * * *"))
def check_alerts():
    _run_task("check-alerts")


@app.function(image=node_image, secrets=[secret], timeout=300, schedule=modal.Cron("0 3 * * *"))
def mongo_retention():
    _run_task("mongo-retention")


@app.cls(image=dumbodb_image, secrets=[dumbodb_secret], volumes={"/var/lib/dumbodb": dumbodb_data},
         min_containers=0, max_containers=1, scaledown_window=3600, startup_timeout=300)
class DumboDB:
    """Metadata store. One container max, data on a Volume; scales to zero when idle.

    Wake via address_() before connecting (resolve_env does this for web/crons).
    Modal's inactive-warm alert counts method invocations only, not Mongo TCP
    traffic, so we avoid min_containers=1 and pay cold start on wake instead.

    `modal run deploy/modal/app.py::dumbodb_address` prints the tunnel address.
    """

    @modal.enter()
    def start(self):
        import socket
        import time

        self.tunnel_cm = modal.forward(27017, unencrypted=True)
        tunnel = self.tunnel_cm.__enter__()
        self.address = "%s:%s" % tunnel.tcp_socket
        address_dict["address"] = self.address
        self.proc = subprocess.Popen(["/usr/local/bin/clickstack-dumbodb-entrypoint.sh"])
        for _ in range(60):
            if self.proc.poll() is not None:
                raise RuntimeError(f"dumbodb exited with {self.proc.returncode}")
            try:
                with socket.create_connection(("127.0.0.1", 27017), timeout=1):
                    return
            except OSError:
                time.sleep(1)
        raise RuntimeError("dumbodb did not accept TCP connections within 60s")

    @modal.method()
    def address_(self) -> str:
        """Return the live tunnel address (also satisfies Modal activity metrics)."""
        return self.address

    @modal.exit()
    def stop(self):
        self.proc.terminate()
        self.proc.wait(timeout=30)
        dumbodb_data.commit()


@app.local_entrypoint()
def dumbodb_address():
    print("DUMBODB_ADDRESS=" + modal.Cls.from_name("clickstack", "DumboDB")().address_.remote())


@app.local_entrypoint()
def wake():
    """Cold-start the deployed DumboDB (same as dumbodb_address)."""
    print("DUMBODB_ADDRESS=" + modal.Cls.from_name("clickstack", "DumboDB")().address_.remote())
