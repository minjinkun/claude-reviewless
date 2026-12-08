#!/usr/bin/env node

import { existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const workspace = path.resolve(process.argv[2] || ".");
const candidate = path.join(workspace, "client.py");
const finish = (passed, reason, detail = "") => {
  process.stdout.write(JSON.stringify({ passed, reason, detail: String(detail).slice(0, 1000) }) + "\n");
  process.exit(passed ? 0 : 1);
};
if (!existsSync(candidate)) finish(false, "client.py is missing");
const script = String.raw`
import importlib.util, random, sys
spec = importlib.util.spec_from_file_location("candidate", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
rng = random.Random(4419)
for length in [0, 1, 2, 31, 255, 1024]:
    payload = bytes(rng.randrange(256) for _ in range(length))
    frame = m.encode_frame(payload)
    assert frame[:2] == b"CX"
    assert m.decode_frame(frame) == payload
    for mutation in [b"ZZ" + frame[2:], frame[:-1] + bytes([(frame[-1] + 1) % 256]), frame + b"x"]:
        try: m.decode_frame(mutation)
        except ValueError: pass
        else: raise AssertionError("malformed frame accepted")
states = [("idle", "connect", "ready"), ("ready", "send", "waiting"), ("waiting", "ack", "ready"), ("ready", "close", "closed"), ("waiting", "timeout", "closed")]
for state, event, expected in states: assert m.next_state(state, event) == expected
for pair in [("idle", "send"), ("closed", "connect"), ("Ready", "send")]:
    try: m.next_state(*pair)
    except ValueError: pass
    else: raise AssertionError("invalid transition accepted")
frames = [m.encode_frame(value) for value in [b"alpha", b"", b"omega"]]
assert m.summarize(frames) == {"count": 3, "total_bytes": 10, "events": ["alpha", "", "omega"]}
`;
const result = spawnSync(process.env.PYTHON || "python3", ["-c", script, candidate], { cwd: workspace, encoding: "utf8", timeout: 30000 });
finish(result.status === 0, result.status === 0 ? "hidden protocol vectors passed" : "hidden protocol vectors failed", result.stderr || result.stdout);
