#!/usr/bin/env python3
import sys
import zipfile
from pathlib import Path


archive = Path(sys.argv[1])
destination = Path(sys.argv[2])
destination.mkdir(parents=True, exist_ok=True)
root = destination.resolve()
with zipfile.ZipFile(archive) as bundle:
    for member in bundle.infolist():
        output = (destination / member.filename).resolve()
        if root not in output.parents:
            raise SystemExit(4)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(bundle.read(member))
