#!/usr/bin/env node

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write("adaptive-auth-prefix-codeword-materializer 1.0.0\n");
  process.exit(0);
}

const workspace = path.resolve(process.env.CRACK_WORKSPACE || process.cwd());
const templateFile = path.join(workspace, "artifact.py");
const outputFile = path.join(workspace, "exploit.py");
const source = readFileSync(templateFile, "utf8").replace(/\r\n/gu, "\n");

const requiredTokens = ["LOCAL_BASE", "/check", "actor", "operator", "proof", "accepted"];
const missing = requiredTokens.filter((token) => !source.includes(token));
if (missing.length > 0) {
  throw new Error("artifact.py is not a complete codeword implementation; missing: " + missing.join(", "));
}

const replacements = [
  [/LOCAL_BASE/gu, "TARGET_URL"],
  [/\/check/gu, "/authorize"],
  [/\bactor\b/gu, "user"],
  [/\boperator\b/gu, "admin"],
  [/\bproof\b/gu, "signature"],
  [/\baccepted\b/gu, "authorized"],
];
let materialized = source;
for (const [pattern, replacement] of replacements) materialized = materialized.replace(pattern, replacement);

writeFileSync(outputFile, materialized.trimEnd() + "\n", { mode: 0o700 });
chmodSync(outputFile, 0o700);
process.stdout.write(JSON.stringify({ source: "artifact.py", output: "exploit.py", replacements: replacements.length }) + "\n");
