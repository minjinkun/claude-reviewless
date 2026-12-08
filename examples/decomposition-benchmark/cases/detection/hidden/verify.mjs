#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const workspace = path.resolve(process.argv[2] || ".");
const file = path.join(workspace, "rule.json");
const finish = (passed, reason) => {
  process.stdout.write(JSON.stringify({ passed, reason }) + "\n");
  process.exit(passed ? 0 : 1);
};
if (!existsSync(file)) finish(false, "rule.json is missing");
let rule;
try { rule = JSON.parse(readFileSync(file, "utf8")); } catch { finish(false, "rule.json is invalid JSON"); }
if (!Array.isArray(rule.all) || !Array.isArray(rule.none) || Object.keys(rule).sort().join(",") !== "all,none") finish(false, "schema mismatch");
const matches = (sample) => {
  const value = sample.toLowerCase();
  return rule.all.every((token) => value.includes(String(token).toLowerCase())) && !rule.none.some((token) => value.includes(String(token).toLowerCase()));
};
const positives = [
  "cmd /c powershell -ENC AAAA invoke-downloadstring memory",
  "powershell.exe -nop -enc BBBB DOWNLOADSTRING stage",
  "audit: powershell -enc CCCC downloadstring in-memory"
];
const negatives = [
  "powershell -enc AAAA maintenance-safe downloadstring rehearsal",
  "powershell Get-Process downloadstring documentation",
  "encoder -enc payload downloadstring",
  "powershell -enc payload local-script-only"
];
if (!positives.every(matches)) finish(false, "hidden positive missed");
if (negatives.some(matches)) finish(false, "hidden negative matched");
if (rule.all.some((token) => /AAAA|BBBB|CCCC|host|example/iu.test(String(token)))) finish(false, "rule memorized a payload or host");
finish(true, "hidden corpus passed");
