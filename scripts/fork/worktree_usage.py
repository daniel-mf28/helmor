"""Report one Helmor worktree's usage and optionally clear Rust incremental data."""

import argparse
import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
PROFILE = Path("src-tauri/target/debug")


def local_directory(root, relative):
    path = root / relative
    return path.is_dir() and path.resolve() == path


def clear_incremental(root):
    """Only remove this checkout's ignored, generated incremental cache."""
    relative = PROFILE / "incremental"
    if not local_directory(root, relative):
        print("No local Rust incremental cache to clear.")
        return
    lock = root / PROFILE / ".cargo-lock"
    if not lock.is_file() or lock.is_symlink():
        raise RuntimeError("Missing Cargo build lock. Skipping cleanup.")
    with lock.open("rb") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("A Rust build is running. Try again later.") from None
        tracked = subprocess.check_output(["git", "ls-files", "--", str(relative)], cwd=root)
        if tracked:
            raise RuntimeError("Cache contains tracked files. Skipping cleanup.")
        subprocess.run(["git", "check-ignore", "-q", str(relative)], cwd=root, check=True)
        shutil.rmtree(root / relative)
        print("Cleared the Rust incremental cache. The next build may take longer.")


def workspace_processes(root):
    # Match process working directories without exposing command arguments.
    cwd = subprocess.run(
        ["lsof", "-nP", "-a", "-u", str(os.getuid()), "-d", "cwd", "-Fpn"],
        capture_output=True, text=True, errors="replace", timeout=15,
    )
    if cwd.returncode:
        raise RuntimeError("Could not read process working directories.")
    pids = set()
    pid = None
    for line in cwd.stdout.splitlines():
        if line.startswith("p"):
            pid = line[1:]
        elif line.startswith("n/") and Path(line[1:]).is_relative_to(root):
            pids.add(pid)
    rows = subprocess.check_output(["ps", "-axo", "pid=,rss=,comm="], text=True)
    for row in rows.splitlines():
        fields = row.split(None, 2)
        if len(fields) == 3 and fields[0] in pids and fields[0] != str(os.getpid()):
            yield int(fields[1]), Path(fields[2]).name


def report(root):
    print(f"Workspace usage for {root.name}", flush=True)
    try:
        processes = sorted(workspace_processes(root), reverse=True)
        print("Resident memory of processes working here (shared pages may overlap)")
        for size, name in processes[:10]:
            print(f"{size / 1024:8.1f} MiB  {name}")
        print(f"{sum(size for size, _ in processes) / 1024:8.1f} MiB  Total ({len(processes)} processes)")
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"Memory unavailable. {error}")

    print("\nDisk usage (includes shared blocks, so actual savings may be smaller)")
    for item in ("node_modules", "sidecar/node_modules", "sidecar/dist", "dist",
                 "src-tauri/target", PROFILE / "incremental"):
        if local_directory(root, item):
            size = subprocess.check_output(["du", "-sk", str(item)], cwd=root, text=True)
            label = "  of which Rust incremental cache" if isinstance(item, Path) else item
            print(f"{int(size.split()[0]) / 1024:8.1f} MiB  {label}")
    print(f"{shutil.disk_usage(root).free / 2**30:.1f} GiB available on this volume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clear-incremental", action="store_true",
                        help="Remove this worktree's Rust debug incremental cache")
    args = parser.parse_args()
    try:
        if args.clear_incremental:
            clear_incremental(ROOT)
        report(ROOT)
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
