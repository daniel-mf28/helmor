import fcntl
from pathlib import Path
import subprocess
import tempfile
import unittest

from worktree_usage import PROFILE, clear_incremental


class IncrementalCleanup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        (self.root / ".gitignore").write_text("/src-tauri/target/\n")
        self.cache = self.root / PROFILE / "incremental"
        self.cache.mkdir(parents=True)
        self.lock = self.cache.parent / ".cargo-lock"
        self.lock.touch()
        self.file = self.cache / "cache"
        self.file.touch()

    def test_only_incremental_is_removed(self):
        binary = self.cache.parent / "helmor"
        binary.touch()
        clear_incremental(self.root)
        self.assertTrue(binary.exists())
        self.assertFalse(self.cache.exists())

    def test_busy(self):
        with self.lock.open("rb") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            with self.assertRaisesRegex(RuntimeError, "build is running"):
                clear_incremental(self.root)
        self.assertTrue(self.file.exists())

    def test_symlinked_target(self):
        target = self.root / "src-tauri/target"
        shared = self.root / "shared"
        target.rename(shared)
        target.symlink_to(shared)
        clear_incremental(self.root)
        self.assertTrue(self.file.exists())

    def test_tracked_file(self):
        subprocess.run(["git", "add", "-f", str(self.file)], cwd=self.root, check=True)
        with self.assertRaisesRegex(RuntimeError, "tracked files"):
            clear_incremental(self.root)
        self.assertTrue(self.file.exists())
