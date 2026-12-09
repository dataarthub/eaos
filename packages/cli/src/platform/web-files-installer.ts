export const webFilesInstaller = String.raw`"""Install an immutable SPA build and select it through a single atomic rename."""

import fcntl
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile
import tempfile


def install(stream, destination):
    # Copy only regular files and directories. Never restore archive permissions,
    # symlinks, ownership or special files to the directory shared with nginx.
    with tarfile.open(fileobj=stream, mode="r|gz") as archive:
        for member in archive:
            name = PurePosixPath(member.name)
            if name.is_absolute() or ".." in name.parts:
                raise ValueError("Unsafe path in Web release")
            if name in (PurePosixPath("release.txt"), PurePosixPath("eaos-nginx.conf")):
                continue
            path = destination / name
            if member.isdir():
                path.mkdir(mode=0o755, parents=True, exist_ok=True)
            elif name.parts and member.isfile():
                path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                with archive.extractfile(member) as contents, path.open("xb") as target:
                    shutil.copyfileobj(contents, target)
                path.chmod(0o644)
            else:
                raise ValueError("Unsupported file in Web release")


def select(root, action, version, digest, stream):
    if action not in ("publish", "rollback") or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", version) or version == "latest":
        raise ValueError("A valid immutable Web version is required")
    os.umask(0o022)
    releases = root / "releases"
    releases.mkdir(parents=True, exist_ok=True)
    with (root / ".publish.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        release = releases / version
        with tempfile.TemporaryDirectory(prefix=".web-", dir=root) as temporary:
            staging = Path(temporary)
            if action == "publish":
                if os.path.lexists(release):
                    raise ValueError("Web version already exists")
                files = staging / "files"
                files.mkdir(mode=0o755)
                received = staging / "site.tar.gz"
                hasher = hashlib.sha256()
                with received.open("xb") as output:
                    for block in iter(lambda: stream.read(1 << 20), b""):
                        hasher.update(block)
                        output.write(block)
                if hasher.hexdigest() != digest:
                    raise ValueError("Web archive checksum does not match")
                with received.open("rb") as data:
                    install(data, files)
                index = files / "index.html"
                if not index.is_file() or not index.stat().st_size:
                    raise ValueError("Web release is missing index.html")
                (files / "release.txt").write_text(version + "\n", encoding="utf-8")
                files.rename(release)
            if release.is_symlink() or not (release / "index.html").is_file() or not (release / "release.txt").is_file():
                raise ValueError("Web version does not exist or is incomplete")
            if (release / "release.txt").read_text(encoding="utf-8") != version + "\n":
                raise ValueError("Web version marker does not match")
            link = staging / "current"
            link.symlink_to(Path("releases") / version)
            link.replace(root / "current")
    print(version)


if __name__ == "__main__":
    try:
        if len(sys.argv) != 5:
            raise ValueError("Expected ROOT ACTION VERSION SHA256")
        select(Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.stdin.buffer)
    except (OSError, ValueError, tarfile.TarError, EOFError) as error:
        sys.exit(f"Web release failed: {error}")
`
