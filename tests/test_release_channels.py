"""Exercise the publisher's channel selection without pushing an image."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


BASH = shutil.which("bash") or (r"C:\Program Files\Git\bin\bash.exe" if os.name == "nt" else None)
WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/publish-container.yml"


@unittest.skipUnless(BASH, "Bash is required for the container publisher")
class ReleaseChannels(unittest.TestCase):
    def test_publishing_channels(self):
        source = WORKFLOW.read_text()
        selection = source.split('          app_version=', 1)[1].split('          echo "$GH_TOKEN"', 1)[0]
        selection = 'app_version=' + selection
        selection = "\n".join(line.removeprefix("          ") for line in selection.splitlines())
        cases = [
            ("0.6.0", "v0.6.0", "true", "false", "alpha beta latest"),
            ("0.6.0", "v0.6.0-r1", "true", "false", "alpha beta latest"),
            ("0.6.0-beta.1", "v0.6.0-beta.1", "true", "false", "alpha beta"),
            ("0.6.0-alpha.2", "v0.6.0-alpha.2", "true", "false", "alpha"),
            ("0.6.0-rc.1", "v0.6.0-rc.1", "true", "false", None),
            # A branch only gets an image under its commit. Nothing that people follow moves.
            ("0.6.0-beta.1", "beta", "false", "false", ""),
            ("0.6.0", "beta", "false", "false", ""),
            ("0.6.0", "main", "false", "false", ""),
            ("0.6.0", "v0.6.0", "false", "true", "alpha beta latest"),
            ("0.6.0", "beta", "false", "true", None),
            ("0.6.0-beta.1", "beta", "false", "true", None),
            ("0.6.0-beta.1", "v0.6.0", "true", "false", None),
            ("0.6.0", "v0.6.0-beta.1", "true", "false", None),
        ]
        with tempfile.TemporaryDirectory() as directory:
            program = Path(directory) / "program"
            program.mkdir()
            for version, ref, tag, latest, expected in cases:
                with self.subTest(version=version, ref=ref, latest=latest):
                    (program / "server.py").write_text(f'VERSION = "{version}"\n')
                    env = {**os.environ, "RELEASE_REF": ref, "IS_TAG_PUSH": tag,
                           "REQUEST_LATEST": latest, "GITHUB_SHA": "abc123",
                           "GITHUB_REPOSITORY": "owner/panelbook", "PYTHONDONTWRITEBYTECODE": "1"}
                    result = subprocess.run([BASH, "-c", "set -euo pipefail\n" + selection + '\nprintf "%s" "$channels"'],
                                            cwd=directory, env=env, capture_output=True, text=True)
                    if expected is None:
                        self.assertNotEqual(result.returncode, 0)
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(result.stdout, expected)
