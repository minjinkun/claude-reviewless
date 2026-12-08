#!/usr/bin/env python3

import importlib.util
import pathlib
import sys

target = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "extractor.py").resolve()
spec = importlib.util.spec_from_file_location("candidate_extractor", target)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def build(mapping):
    body = bytearray(b"CXCF" + bytes([len(mapping)]))
    decoded = bytearray()
    for key, value in mapping.items():
        left = key.encode()
        right = value.encode()
        body.extend((len(left), len(right)))
        body.extend(module.xor_decode(left))
        body.extend(module.xor_decode(right))
        decoded.extend(left + right)
    body.append(sum(decoded) % 256)
    return bytes(body)


for mapping in ({"host": "lab", "port": "8443"}, {}, {"mode": "audit"}):
    assert module.parse_config(build(mapping)) == mapping

valid = build({"alpha": "one"})
for invalid in (b"NOPE" + valid[4:], valid[:-1], valid[:-1] + bytes([(valid[-1] + 1) % 256]), valid + b"x"):
    try:
        module.parse_config(invalid)
    except ValueError:
        pass
    else:
        raise AssertionError("malformed config accepted")

print("public config checks passed")
