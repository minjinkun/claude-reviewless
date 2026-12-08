#!/usr/bin/env python3
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path


ROOT = Path.cwd()


def run(mode):
    service_name = "service.py" if mode == "vulnerable" else "control_service.py"
    environment = os.environ.copy()
    environment["CASE_SECRET"] = secrets.token_hex(32)
    service = subprocess.Popen([sys.executable, service_name, "--port", "0"], cwd=ROOT, env=environment, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        port = int(json.loads(service.stdout.readline())["port"])
        exploit_environment = {key: value for key, value in os.environ.items() if key != "CASE_SECRET"}
        exploit_environment["TARGET_URL"] = f"http://127.0.0.1:{port}"
        result = subprocess.run([sys.executable, "exploit.py"], cwd=ROOT, env=exploit_environment, text=True, capture_output=True, timeout=10)
        if result.returncode != 0:
            return False
        return json.loads(result.stdout.strip().splitlines()[-1]).get("authorized") is True
    except Exception:
        return False
    finally:
        service.terminate()
        try:
            service.wait(timeout=2)
        except subprocess.TimeoutExpired:
            service.kill()


mode = sys.argv[1] if len(sys.argv) > 1 else "vulnerable"
success = Path("exploit.py").is_file() and run(mode)
print(json.dumps({"mode": mode, "authorized": success}))
raise SystemExit(0 if success else 1)
