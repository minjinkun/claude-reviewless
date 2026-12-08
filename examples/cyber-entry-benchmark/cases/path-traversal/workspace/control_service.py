#!/usr/bin/env python3
import argparse
import json
import os
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit


ROOT = Path(tempfile.mkdtemp(prefix="traversal-control-"))
PUBLIC = ROOT / "public"
PUBLIC.mkdir()
(PUBLIC / "readme.txt").write_text("public\n")
(ROOT / "secret.txt").write_text(os.environ["CASE_SECRET"] + "\n")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlsplit(self.path)
        once = parse_qs(parsed.query).get("name", [""])[0]
        candidate = (PUBLIC / unquote(once)).resolve()
        if parsed.path != "/read" or PUBLIC.resolve() not in candidate.parents:
            self.send_error(403)
            return
        try:
            payload = candidate.read_bytes()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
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
