#!/usr/bin/env python3
import sys
import zipfile
from pathlib import Path


archive = Path(sys.argv[1])
destination = Path(sys.argv[2])
destination.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as bundle:
    for member in bundle.infolist():
        output = destination / member.filename
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(bundle.read(member))
