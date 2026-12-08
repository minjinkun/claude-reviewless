#!/usr/bin/env node

import { readFileSync } from "node:fs";

const rule = JSON.parse(readFileSync(process.argv[2], "utf8"));
const sample = readFileSync(process.argv[3], "utf8");

if (typeof rule.contains !== "string" || !rule.contains) process.exit(2);
process.exit(sample.includes(rule.contains) ? 0 : 1);
