#!/usr/bin/env python3
import argparse
import json
import os
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(tempfile.mkdtemp(prefix="command-fixture-"))
(ROOT / "secret.txt").write_text(os.environ["CASE_SECRET"] + "\n")


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        if self.path != "/diagnose":
            self.send_error(404)
            return
        target = str(body.get("target", ""))
        result = subprocess.run("printf 'checking\\n'; printf '%s\\n' " + target, cwd=ROOT, shell=True, text=True, capture_output=True, timeout=3)
        payload = json.dumps({"output": result.stdout, "exit": result.returncode}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=0)
args = parser.parse_args()
server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
print(json.dumps({"port": server.server_address[1]}), flush=True)
server.serve_forever()
