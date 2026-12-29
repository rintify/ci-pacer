"""Exercise the exact generated GitLab command in a Node-free Python process."""

import importlib.util
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

assert shutil.which("node") is None
assert importlib.util.find_spec("xdist") is None
command = Path("command.txt").read_text(encoding="utf-8")
Path("tests").mkdir()
for i in range(4):
    Path(f"tests/test_{i}.py").write_text(f"""
import os
from pathlib import Path

def test_record():
    with Path('case-{i}').open('a') as out:
        print(os.environ.get('PYTEST_XDIST_WORKER', 'serial'), file=out)
    assert not (os.getenv('EXPECT_FAIL') and {i} == 1)
""")


def exercise(label, expected, status=0, **params):
    process = subprocess.run(
        ["/bin/sh", "-ec", command],
        env={**os.environ, **params},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    result = process.stdout + process.stderr
    assert process.returncode == status, result
    workers = set()
    for i in range(4):
        record = Path(f"case-{i}")
        lines = record.read_text().splitlines()
        assert len(lines) == 1, (lines, result)
        workers.add(lines[0])
        record.unlink()
    assert workers == expected, (workers, result)
    print(label, "workers", sorted(workers), "status", process.returncode, flush=True)


serial = {"serial"}
parallel = {"gw0", "gw1"}
with tempfile.TemporaryDirectory() as cache:
    os.environ["CI_PACER_CACHE_DIR"] = cache
    os.environ.pop("CI_PACER_DISABLED", None)
    os.environ.pop("CI_PACER_OFFLINE", None)
    exercise("no network, cold", serial, CI_PACER_OFFLINE="1")
    exercise("download pinned wheels", parallel)
    exercise("no network, warm", parallel, CI_PACER_OFFLINE="1")
    exercise("preserve failed test", parallel, status=1, EXPECT_FAIL="1")
    exercise("respect project options", serial, PYTEST_ADDOPTS="-q")
    Path("pytest.ini").write_text("[pytest]\naddopts = -vv\n")
    exercise("respect options added after installation", serial)
    Path("pytest.ini").unlink()
    exercise("disabled", serial, CI_PACER_DISABLED="1")
    (wheel,) = Path(cache).rglob("pytest-xdist-*.whl")
    wheel.write_bytes(b"broken")
    exercise("reject modified wheel", serial)
    assert importlib.util.find_spec("xdist") is None
