"""Modal mounts app.py at /root in containers, so its sibling import
(mongo_env) must be copied to /root in every image or containers crash-loop
at startup with ModuleNotFoundError (MSG-3413)."""

from pathlib import Path

APP_PY = Path(__file__).with_name("app.py").read_text()


def test_every_image_ships_mongo_env_next_to_app_py():
    for image in ("node_image", "ingest_image", "dumbodb_image"):
        block = APP_PY.split(f"{image} = (", 1)[1].split("\n\n", 1)[0]
        assert 'add_local_file(ROOT / "deploy/modal/mongo_env.py", "/root/mongo_env.py", copy=True)' in block, image
