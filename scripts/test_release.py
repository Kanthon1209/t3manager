"""Exercise CI gating and extraction without using deployment credentials."""
import io
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch


release = runpy.run_path(str(Path(__file__).with_name("pull-release.py")))
revision = "a" * 40


class ReleaseTest(unittest.TestCase):
    def test_build_gate(self):
        for sha, result in [(revision, "failure"), ("b" * 40, "success"), (revision, None)]:
            run = {"head_sha": sha, "conclusion": result}
            fetch = Mock(return_value={"workflow_runs": [run]})
            wait = release["successful_run"]
            with patch.dict(wait.__globals__, fetch=fetch), self.assertRaises(SystemExit):
                wait(revision, 0)

    def test_wait_for_build(self):
        run = {"head_sha": revision, "conclusion": "success"}
        fetch = Mock(side_effect=[{"workflow_runs": []}, {"workflow_runs": [run]}])
        wait = release["successful_run"]
        with patch.dict(wait.__globals__, fetch=fetch), patch("time.sleep"):
            self.assertEqual(wait(revision, 60), run)

    def test_publish_permissions_and_revision(self):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w:gz") as archive:
            for name in ("REVISION", "server", "init-role.sh", "web/index.html"):
                entry = tarfile.TarInfo(name)
                entry.size = len(revision)
                entry.mode = 0o600
                archive.addfile(entry, io.BytesIO(revision.encode()))
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "verified"
            with self.assertRaises(SystemExit):
                release["unpack"](raw.getvalue(), target, "b" * 40)
            self.assertFalse(target.exists())
            release["unpack"](raw.getvalue(), target, revision)
            for name, mode in [(".", 0o755), ("web", 0o755), ("web/index.html", 0o644),
                               ("server", 0o755), ("init-role.sh", 0o755)]:
                self.assertEqual((target / name).stat().st_mode & 0o777, mode)
            self.assertEqual(Path(tmp).stat().st_mode & 0o777, 0o700)
