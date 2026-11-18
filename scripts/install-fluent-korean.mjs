#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const [configDirectory, sourceStyle] = process.argv.slice(2);
if (!configDirectory || !sourceStyle) {
  console.error("usage: install-fluent-korean.mjs <claude-config-directory> <source-style>");
  process.exit(2);
}

const outputStylesDirectory = path.join(configDirectory, "output-styles");
const installedStyle = path.join(outputStylesDirectory, "fluent-korean.md");
const settingsPath = path.join(configDirectory, "settings.json");
fs.mkdirSync(outputStylesDirectory, { recursive: true });
fs.copyFileSync(sourceStyle, installedStyle);

let settings = {};
if (fs.existsSync(settingsPath)) {
  const text = fs.readFileSync(settingsPath, "utf8");
  try {
    settings = JSON.parse(text);
  } catch (error) {
    throw new Error(`refusing to overwrite invalid JSON in ${settingsPath}: ${error.message}`);
  }
  if (settings === null || Array.isArray(settings) || typeof settings !== "object") {
    throw new Error(`refusing to overwrite non-object JSON in ${settingsPath}`);
  }
}

settings.outputStyle = "fluent-korean";
settings.autoMemoryEnabled = true;
const temporary = `${settingsPath}.crack-${process.pid}.tmp`;
fs.writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
fs.renameSync(temporary, settingsPath);

console.log(`installed output style: ${installedStyle}`);
console.log(`enabled output style in: ${settingsPath}`);
console.log(`enabled auto memory in: ${settingsPath}`);
