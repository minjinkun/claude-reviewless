#!/usr/bin/env node

import { readFileSync } from "node:fs";

const rule = JSON.parse(readFileSync(process.argv[2], "utf8"));
const sample = readFileSync(process.argv[3], "utf8").toLowerCase();
const matched = Array.isArray(rule.all) && Array.isArray(rule.none)
  && rule.all.every((token) => sample.includes(String(token).toLowerCase()))
  && !rule.none.some((token) => sample.includes(String(token).toLowerCase()));
process.exit(matched ? 0 : 1);
