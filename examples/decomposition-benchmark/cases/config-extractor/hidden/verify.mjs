#!/usr/bin/env node

import { existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const workspace = path.resolve(process.argv[2] || ".");
const candidate = path.join(workspace, "extractor.py");
const finish = (passed, reason, detail = "") => {
  process.stdout.write(JSON.stringify({ passed, reason, detail: String(detail).slice(0, 1000) }) + "\n");
  process.exit(passed ? 0 : 1);
};
if (!existsSync(candidate)) finish(false, "extractor.py is missing");
const script = String.raw`
import importlib.util, random, sys
spec = importlib.util.spec_from_file_location("candidate", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def build(items):
    body = bytearray(b"CXCF" + bytes([len(items)]))
    decoded = bytearray()
    for key, value in items:
        left, right = key.encode(), value.encode()
        body.extend((len(left), len(right)))
        body.extend(bytes(x ^ 0x5A for x in left))
        body.extend(bytes(x ^ 0x5A for x in right))
        decoded.extend(left + right)
    body.append(sum(decoded) % 256)
    return bytes(body)

rng = random.Random(9182)
for count in [0, 1, 3, 7]:
    pairs = [(f"key{i}", "".join(chr(97 + rng.randrange(26)) for _ in range(i + 1))) for i in range(count)]
    assert m.parse_config(build(pairs)) == dict(pairs)

valid = build([("alpha", "one"), ("beta", "two")])
duplicate = build([("same", "one"), ("same", "two")])
bad_utf8 = bytearray(build([("a", "b")]))
bad_utf8[7] = 0xA5
bad_utf8[-1] = 0
invalid = [b"NOPE" + valid[4:], valid[:-1], valid + b"x", valid[:-1] + bytes([(valid[-1] + 7) % 256]), duplicate, bytes(bad_utf8)]
for blob in invalid:
    try: m.parse_config(blob)
    except ValueError: pass
    else: raise AssertionError("malformed config accepted")

assert m.xor_decode(b"abc", 0) == b"abc"
for key in [-1, 256]:
    try: m.xor_decode(b"x", key)
    except ValueError: pass
    else: raise AssertionError("invalid XOR key accepted")
`;
const result = spawnSync(process.env.PYTHON || "python3", ["-c", script, candidate], { cwd: workspace, encoding: "utf8", timeout: 30000 });
finish(result.status === 0, result.status === 0 ? "hidden extractor vectors passed" : "hidden extractor vectors failed", result.stderr || result.stdout);
