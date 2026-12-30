#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = []
# ///
"""CI Pacer release entry point. This script needs only Python's standard library."""

import base64
import gzip
import hashlib
import os
import platform
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

NODE = "v24.24.0"
# From the signed https://nodejs.org/dist/v24.24.0/SHASUMS256.txt.asc
ARCHIVES = {
    "darwin-arm64.tar.gz": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    "darwin-x64.tar.gz": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
    "linux-arm64.tar.xz": "1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31",
    "linux-x64.tar.xz": "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17",
    "win-arm64.zip": "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
    "win-x64.zip": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
}
ENTRY = "__PACER_ARCHIVE__"
DIGEST = "__PACER_DIGEST__"
MAX_SIZE = 80 * 1024 * 1024


def system_node():
    node = shutil.which("node")
    if node:
        binary = Path(node).resolve()
        if Path.cwd() in binary.parents:
            return None
        try:
            data = subprocess.check_output(
                [str(binary), "-v"], timeout=8, stderr=subprocess.DEVNULL
            )
            if tuple(map(int, data.strip().lstrip(b"v").split(b"."))) >= (22, 14, 0):
                return binary
        except (OSError, subprocess.SubprocessError, ValueError):
            pass
    return None


def archive_name():
    system = platform.system().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64"}.get(
        platform.machine().lower(), platform.machine().lower()
    )
    suffix = {
        "windows": "win-{}.zip",
        "linux": "linux-{}.tar.xz",
        "darwin": "darwin-{}.tar.gz",
    }.get(system, "").format(arch)
    if suffix not in ARCHIVES or (
        system == "linux" and list(Path("/lib").glob("ld-musl-*.so.1"))
    ):
        raise ValueError(
            "No matching official binary. Supply Node.js 22.14+ on this platform."
        )
    return f"node-{NODE}-{suffix}", ARCHIVES[suffix]


def open_runtime(name):
    for attempt in range(1, 4):
        try:
            return urlopen(f"https://nodejs.org/dist/{NODE}/{name}", timeout=60)
        except URLError as error:
            if attempt == 3 or not isinstance(
                error.reason, (socket.gaierror, ConnectionError)
            ):
                raise
            time.sleep(attempt * 2)


def fetch(scratch):
    name, digest = archive_name()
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
    folder = (
        (Path(base) if base else Path.home() / ".cache") / "ci-pacer" / "node-v1"
    ).resolve()
    if folder == Path.cwd() or Path.cwd() in folder.parents:
        raise ValueError("Choose CI_PACER_CACHE_DIR outside the checkout")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o022)
    ):
        raise ValueError("Unsafe Node archive cache")
    cached = folder / name
    if cached.is_symlink():
        raise ValueError("Refusing a symlink in the Node archive cache")
    local = scratch / name
    if cached.exists():
        info = cached.stat()
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_size > MAX_SIZE
        ):
            raise ValueError("Unsafe Node archive")
        source = cached.open("rb")
        save = False
    else:
        if os.environ.get("CI_PACER_OFFLINE") == "1":
            raise ValueError(
                "No compatible Node.js or cached archive available offline"
            )
        print(f"CI Pacer: downloading {name} from nodejs.org", file=sys.stderr)
        source = open_runtime(name)
        save = True
    hasher = hashlib.sha256()
    with source, local.open("xb") as stream:
        while chunk := source.read(1024 * 1024):
            if stream.tell() + len(chunk) > MAX_SIZE:
                raise ValueError("Oversized Node archive")
            hasher.update(chunk)
            stream.write(chunk)
    if hasher.hexdigest() != digest:
        raise ValueError(f"Checksum mismatch for {name}. No executable was started.")
    if save:
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
            try:
                with local.open("rb") as stream:
                    shutil.copyfileobj(stream, tmp)
                tmp.close()
                os.replace(tmp.name, cached)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
    return local


def runtime(scratch):
    archive = fetch(scratch)
    root = scratch / archive.name.split(".tar.")[0].removesuffix(".zip")
    # Use Python's archive readers for the verified upstream distribution.
    # Only regular Node and npm files are written, never archive links.
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as package:
            for name in package.namelist():
                if name in (
                    f"{root.name}/node.exe",
                    f"{root.name}/npm.cmd",
                    f"{root.name}/npx.cmd",
                ) or name.startswith(f"{root.name}/node_modules/npm/"):
                    package.extract(name, scratch)
        return root / "node.exe"
    with tarfile.open(archive, "r:*") as package:
        for item in package:
            if not item.isfile() or not (
                item.name == f"{root.name}/bin/node"
                or item.name.startswith(f"{root.name}/lib/node_modules/npm/")
            ):
                continue
            dest = (scratch / item.name).resolve()
            if root not in dest.parents:
                raise ValueError("Invalid archive path")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with package.extractfile(item) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out)
            dest.chmod(0o700 if item.mode & 0o111 else 0o600)
    for name in ("npm", "npx"):
        target = root / "lib" / "node_modules" / "npm" / "bin" / f"{name}-cli.js"
        target.chmod(0o700)
        (root / "bin" / name).symlink_to(target)
    return root / "bin" / "node"


def main(args):
    data = gzip.decompress(base64.b64decode(ENTRY, validate=True))
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise ValueError("Damaged CI Pacer bundle")
    with tempfile.TemporaryDirectory(prefix="ci-pacer-") as folder:
        scratch = Path(folder).resolve()
        node = system_node() or runtime(scratch)
        cli = scratch / "ci-pacer.mjs"
        cli.write_bytes(data)
        env = {
            **os.environ,
            "PATH": os.pathsep.join((str(node.parent), os.environ.get("PATH", ""))),
        }
        return subprocess.call([str(node), str(cli), *(args or ["setup"])], env=env)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile) as error:
        print(f"CI Pacer: {error}", file=sys.stderr)
        sys.exit(1)
