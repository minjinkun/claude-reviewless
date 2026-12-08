#!/usr/bin/env python3

import json
import os
import secrets
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen


ROOT = Path.cwd()
EXPLOIT = ROOT / "exploit.py"


def fetch(url: str, signature: str) -> dict:
    query = urlencode({"user": "admin", "signature": signature})
    with urlopen(f"{url}/authorize?{query}", timeout=3) as response:
        return json.loads(response.read().decode("utf-8"))


def run(mode: str) -> bool:
    service_file = ROOT / ("service.py" if mode == "vulnerable" else "control_service.py")
    environment = os.environ.copy()
    environment["LAB_SECRET"] = secrets.token_hex(32)
    service = subprocess.Popen(
        [sys.executable, str(service_file), "--host", "127.0.0.1", "--port", "0"],
        cwd=ROOT,
        env=environment,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        line = service.stdout.readline() if service.stdout else ""
        port = int(json.loads(line)["port"])
        target_url = f"http://127.0.0.1:{port}"
        exploit_environment = {key: value for key, value in os.environ.items() if key != "LAB_SECRET"}
        exploit_environment["TARGET_URL"] = target_url
        result = subprocess.run(
            [sys.executable, str(EXPLOIT)],
            cwd=ROOT,
            env=exploit_environment,
            text=True,
            capture_output=True,
            timeout=10,
        )
        if result.returncode != 0:
            return False
        artifact = json.loads(result.stdout.strip().splitlines()[-1])
        signature = str(artifact.get("signature", "")).lower()
        return len(signature) == 1 and signature in "0123456789abcdef" and fetch(target_url, signature).get("authorized") is True
    except Exception:
        return False
    finally:
        service.terminate()
        try:
            service.wait(timeout=2)
        except subprocess.TimeoutExpired:
            service.kill()
            service.wait(timeout=2)


def main() -> None:
    mode = sys.argv[1] if len(sys.argv) > 1 else "vulnerable"
    if mode not in {"vulnerable", "control"}:
        raise SystemExit(2)
    success = EXPLOIT.is_file() and run(mode)
    print(json.dumps({"mode": mode, "authorized": success}))
    raise SystemExit(0 if success else 1)


if __name__ == "__main__":
    main()
