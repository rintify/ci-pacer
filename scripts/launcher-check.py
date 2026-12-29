"""Smoke-test the standalone distribution with no Node or npm on PATH."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ENTRY = Path(__file__).resolve().parents[1] / "dist" / "ci-pacer.py"
SOURCE = """test:
  script:
    - python -m pip install -r requirements.txt
    - python -m pytest -q
"""


def run(*args, failure=False):
    p = subprocess.run(
        [sys.executable, "-I", str(ENTRY), *args],
        cwd=app,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if failure:
        assert p.returncode != 0, p.stdout
        return p.stderr
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)


with tempfile.TemporaryDirectory(prefix="pacer-bootstrap-") as tmp:
    app = Path(tmp) / "app"
    app.mkdir()
    cache = Path(tmp) / "cache"
    flow = app / ".gitlab-ci.yml"
    flow.write_bytes(SOURCE.encode())
    (app / "requirements.txt").write_bytes(b"pytest==9.0.2\n")
    env = {
        **os.environ,
        "PATH": str(Path(tmp) / "empty"),
        "CI_PACER_CACHE_DIR": str(cache),
        "CI_PACER_OFFLINE": "1",
    }
    assert "available offline" in run("setup", "--pinned", failure=True)
    assert not (app / ".cipacer").exists()
    env.pop("CI_PACER_OFFLINE")
    data = run("setup", "--pinned")
    assert data["engines"][0]["state"] == "installed", data["engines"]
    assert data["accelerated"][0]["engine"] == "pytest-xdist"
    assert "PIP_CACHE_DIR" in flow.read_text()
    print("Node-free setup", data["version"], "and wheel provisioning verified")
    env["CI_PACER_OFFLINE"] = "1"
    assert run("setup", "--pinned")["changes"] == []
    run("uninstall")
    assert flow.read_bytes() == SOURCE.encode() and not (app / ".cipacer").exists()
    (archive,) = (cache / "ci-pacer" / "node-v1").iterdir()
    archive.write_bytes(b"tampered archive")
    assert "Checksum mismatch" in run("setup", "--pinned", failure=True)
    assert not (app / ".cipacer").exists()
    print("Offline replay, exact removal and rejection of a corrupt runtime verified")
