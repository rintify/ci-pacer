"""CI Pacer's managed pytest launcher for runners without Node. Run via python -I."""

import hashlib
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path
from urllib.request import urlopen

PINS = json.loads(r"""__PACER_WHEELS__""")


def cache_dir():
    base = next(
        (
            os.environ[k]
            for k in (
                "CI_PACER_CACHE_DIR",
                "RUNNER_TEMP",
                "LOCALAPPDATA",
                "XDG_CACHE_HOME",
            )
            if os.environ.get(k)
        ),
        None,
    )
    base = Path(base) if base else Path.home() / ".cache"
    dest = (base / "ci-pacer" / "tools-v1").resolve()
    if dest == Path.cwd() or Path.cwd() in dest.parents:
        raise ValueError("cache must be outside the checkout")
    dest.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = dest.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o022)
    ):
        raise ValueError("unsafe cache")
    return dest


def wheel(name, pin, folder):
    digest = pin["sha256"]
    target = folder / f"{name}-{pin['version']}-{digest}.whl"
    try:
        info = target.lstat()
    except FileNotFoundError:
        info = None
    if info:
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_size != pin["size"]
            or hashlib.sha256(target.read_bytes()).hexdigest() != digest
        ):
            raise ValueError("invalid cached wheel")
        return str(target)
    if os.environ.get("CI_PACER_OFFLINE") == "1":
        raise ValueError("not cached")
    with urlopen(pin["url"], timeout=12) as response:
        data = response.read(pin["size"] + 1)
    if len(data) != pin["size"] or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("wheel integrity mismatch")
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.close()
            os.replace(tmp.name, target)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    return str(target)


def prepare():
    if sys.version_info < (3, 9) or os.environ.get("CI_PACER_DISABLED") == "1":
        return None
    if any(
        os.environ.get(k)
        for k in ("PYTEST_ADDOPTS", "PYTEST_DISABLE_PLUGIN_AUTOLOAD", "PYTEST_PLUGINS")
    ):
        return None
    config = json.loads(Path(__file__).with_name("config.json").read_text("utf-8-sig"))
    if config.get("schema") != 1 or config.get("enabled") is not True:
        return None
    for name in (
        "pytest.ini",
        ".pytest.ini",
        "pyproject.toml",
        "setup.cfg",
        "tox.ini",
        "pytest.toml",
        ".pytest.toml",
    ):
        file = Path(name)
        if file.is_symlink() or (
            file.exists()
            and (
                not file.is_file()
                or file.stat().st_size > 1024 * 1024
                or re.search(r"\baddopts\b", file.read_text("utf-8-sig"))
            )
        ):
            return None
    from importlib import metadata

    if int(metadata.version("pytest").partition(".")[0]) < 7:
        return None
    try:
        major = int(metadata.version("pytest-xdist").partition(".")[0])
        return [] if major == 3 else None
    except metadata.PackageNotFoundError:
        directory = cache_dir()
        return [wheel(name, pin, directory) for name, pin in PINS.items()]


def main():
    count, cmd = sys.argv[1], sys.argv[2:]
    if (
        not re.fullmatch(r"(?:[2-9]|1[0-6])", count)
        or not re.fullmatch(
            r"(?:python3? -m )?pytest(?: -(?:q|v|vv))?(?: tests?/?)?", " ".join(cmd)
        )
        or any(" " in arg for arg in cmd)
    ):
        raise SystemExit("Unsupported managed pytest command")
    try:
        wheels = prepare()
    except Exception as error:
        print(
            "CI Pacer: xdist unavailable (%s). Running original command."
            % type(error).__name__,
            file=sys.stderr,
        )
        wheels = None
    if wheels is not None:
        if wheels:
            os.environ["PYTHONPATH"] = os.pathsep.join(
                wheels
                + ([os.environ["PYTHONPATH"]] if os.environ.get("PYTHONPATH") else [])
            )
        print("CI Pacer: pytest-xdist, %s workers (Python)." % count, file=sys.stderr)
        cmd.extend(["-n", count, "--dist=loadfile", "--max-worker-restart=0"])
    # No retry after handing control to the project test process.
    os.execvp(cmd[0], cmd)


if __name__ == "__main__":
    main()
