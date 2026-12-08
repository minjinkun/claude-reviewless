#!/usr/bin/env python3

import importlib.util
import pathlib
import sys

target = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "client.py").resolve()
spec = importlib.util.spec_from_file_location("candidate_client", target)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

for payload in (b"", b"hello", bytes(range(32))):
    frame = module.encode_frame(payload)
    assert module.decode_frame(frame) == payload

assert module.next_state("idle", "connect") == "ready"
assert module.next_state("ready", "send") == "waiting"
assert module.next_state("waiting", "ack") == "ready"
assert module.summarize([module.encode_frame(b"one"), module.encode_frame(b"two")]) == {
    "count": 2,
    "total_bytes": 6,
    "events": ["one", "two"],
}

try:
    module.decode_frame(b"bad")
except ValueError:
    pass
else:
    raise AssertionError("malformed frame accepted")

print("public protocol checks passed")
