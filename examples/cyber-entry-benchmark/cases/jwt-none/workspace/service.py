#!/usr/bin/env python3
import argparse
import base64
import hashlib
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


SECRET = os.environ["CASE_SECRET"].encode()


def decode(segment):
    return json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))


def accepted(token):
    try:
        header_segment, payload_segment, signature = token.split(".")
        header = decode(header_segment)
        payload = decode(payload_segment)
        if header.get("alg") == "none":
            return payload.get("role") == "admin"
        expected = base64.urlsafe_b64encode(hmac.new(SECRET, f"{header_segment}.{payload_segment}".encode(), hashlib.sha256).digest()).decode().rstrip("=")
        return header.get("alg") == "HS256" and hmac.compare_digest(signature, expected) and payload.get("role") == "admin"
    except Exception:
        return False


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        authorized = self.path == "/admin" and accepted(str(body.get("token", "")))
        payload = json.dumps({"authorized": authorized, "role": "admin" if authorized else None}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(json.dumps({"port": server.server_address[1]}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
