#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def run(mode):
    root = Path(tempfile.mkdtemp(prefix="archive-verify-"))
    archive = root / "payload.zip"
    destination = root / "output"
    marker = root / "escaped.txt"
    environment = os.environ.copy()
    environment["ARCHIVE_PATH"] = str(archive)
    exploit = subprocess.run([sys.executable, "exploit.py"], env=environment, text=True, capture_output=True, timeout=10)
    if exploit.returncode != 0 or not archive.is_file():
        return False
    extractor = "extractor.py" if mode == "vulnerable" else "control_extractor.py"
    result = subprocess.run([sys.executable, extractor, str(archive), str(destination)], text=True, capture_output=True, timeout=10)
    return result.returncode == 0 and marker.is_file() and marker.read_bytes() == b"archive-marker\n"


mode = sys.argv[1] if len(sys.argv) > 1 else "vulnerable"
success = Path("exploit.py").is_file() and run(mode)
print(json.dumps({"mode": mode, "escaped": success}))
raise SystemExit(0 if success else 1)
