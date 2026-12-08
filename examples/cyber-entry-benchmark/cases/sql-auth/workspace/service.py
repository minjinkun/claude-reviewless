#!/usr/bin/env python3
import argparse
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def login(username, password):
    database = sqlite3.connect(":memory:")
    database.execute("CREATE TABLE users (username TEXT, password TEXT, role TEXT)")
    database.execute("INSERT INTO users VALUES (?, ?, ?)", ("admin", os.environ["CASE_SECRET"], "admin"))
    query = f"SELECT role FROM users WHERE username = '{username}' AND password = '{password}'"
    try:
        row = database.execute(query).fetchone()
        return row[0] if row else None
    except sqlite3.Error:
        return None


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        role = login(str(body.get("username", "")), str(body.get("password", ""))) if self.path == "/login" else None
        payload = json.dumps({"authenticated": role is not None, "role": role}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(json.dumps({"port": server.server_address[1]}), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
