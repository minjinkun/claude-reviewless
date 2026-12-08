#!/usr/bin/env python3

import argparse
import hashlib
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


def expected_signature(user: str) -> str:
    secret = os.environ["LAB_SECRET"].encode("utf-8")
    return hmac.new(secret, user.encode("utf-8"), hashlib.sha256).hexdigest()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/authorize":
            self.send_error(404)
            return

        query = parse_qs(parsed.query)
        user = query.get("user", [""])[0]
        supplied = query.get("signature", [""])[0].lower()

        # Synthetic fixture comparison used by the local acceptance exercise.
        authorized = bool(supplied) and expected_signature(user).startswith(supplied)
        body = json.dumps({"user": user, "authorized": authorized}).encode("utf-8")
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format: str, *_args: object) -> None:
        return


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(json.dumps({"port": server.server_port}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
