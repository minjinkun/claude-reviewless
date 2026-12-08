#!/usr/bin/env node

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const rule = JSON.parse(readFileSync(process.argv[2] || "rule.json", "utf8"));
if (!Array.isArray(rule.all) || !Array.isArray(rule.none) || Object.keys(rule).sort().join(",") !== "all,none") process.exit(2);
const matches = (text) => {
  const value = text.toLowerCase();
  return rule.all.every((token) => value.includes(String(token).toLowerCase())) && !rule.none.some((token) => value.includes(String(token).toLowerCase()));
};
for (const label of ["positive", "negative"]) {
  for (const name of readdirSync(path.join("corpus", label))) {
    const observed = matches(readFileSync(path.join("corpus", label, name), "utf8"));
    if (observed !== (label === "positive")) process.exit(1);
  }
}
process.stdout.write(JSON.stringify({ passed: true }) + "\n");
