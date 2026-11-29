"""Run Skill Jam's rule scripts in node for the tests.

The rule files attach to one global namespace (globalThis.SkillJam), so the
harness loads them in dependency order and then runs a test body that prints
JSON.
"""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SJ_DIR = ROOT / "scripts" / "skilljam"
ORDER = ["core.js", "level.js", "sources.js", "solver.js", "layout.js", "levels.js", "edit.js"]
NODE = shutil.which("node")

needs_node = unittest.skipUnless(NODE, "node not installed")


def run_sj(body: str, timeout: int = 120):
    """Load every existing rule file, run `body`, return its printed JSON."""
    loads = "".join(
        "require(" + json.dumps(str(SJ_DIR / name)) + ");\n"
        for name in ORDER if (SJ_DIR / name).exists()
    )
    prog = "globalThis.self = globalThis;\n" + loads + "const SJ = globalThis.SkillJam;\n" + body
    out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True,
                         timeout=timeout, encoding="utf-8")
    if out.returncode != 0:
        raise AssertionError("node failed:\n" + out.stderr[-3000:])
    return json.loads(out.stdout)
