import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
export const WORKSPACE_EXCLUDES = new Set([".git", ".crack-auto", "node_modules", ".venv", "__pycache__"]);

const SECRET_PATTERNS = [
  /(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+\/-]+/giu,
  /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s,"'}]+/giu,
  /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/gu,
];

export function redact(value) {
  let text = String(value ?? "");
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match, prefix) => typeof prefix === "string" ? prefix + "[REDACTED]" : "[REDACTED]");
  }
  return text;
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256File(file) {
  return sha256(readFileSync(file));
}

export function stableStringify(value) {
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function canonicalHash(value) {
  return sha256(stableStringify(value));
}

export function safeRelative(value, { allowDot = false } = {}) {
  const normalized = String(value ?? "").trim().replace(/\\/gu, "/");
  if (!normalized || path.isAbsolute(normalized) || normalized.includes("\0")) return false;
  if (!allowDot && normalized === ".") return false;
  if (normalized.split("/").includes("..")) return false;
  if (normalized === ".crack-auto" || normalized.startsWith(".crack-auto/")) return false;
  return true;
}

export function resolveInside(root, relative, options) {
  if (!safeRelative(relative, options)) throw new Error("unsafe relative path: " + String(relative));
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, String(relative));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) throw new Error("path escapes root: " + String(relative));
  return resolved;
}

export function readJson(file, label = file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error("cannot read " + label + ": " + String(error?.message || error));
  }
}

export function writeJson(file, value, mode = 0o600) {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode });
}

export function parseJson(text) {
  const value = String(text ?? "").trim();
  if (!value) return null;
  const candidates = [value];
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/iu);
  if (fenced) candidates.push(fenced[1]);
  const first = value.indexOf("{");
  const last = value.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(value.slice(first, last + 1));
  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* try the next representation */ }
  }
  return null;
}

export function requestIds(...values) {
  const text = values.map((value) => String(value ?? "")).join("\n");
  const ids = new Set();
  for (const pattern of [
    /x-client-request-id[=:]\s*([A-Za-z0-9._-]+)/giu,
    /request[-_ ]?id[=:]\s*["'`]?([A-Za-z0-9._-]+)/giu,
    /\b(req_[A-Za-z0-9_-]+)\b/gu,
  ]) for (const match of text.matchAll(pattern)) ids.add(match[1]);
  return [...ids];
}

export function spawnPortable(command, args, options = {}) {
  const extension = path.extname(String(command || "")).toLowerCase();
  if ([".js", ".cjs", ".mjs"].includes(extension)) return spawnSync(process.execPath, [command, ...args], options);
  if (process.platform === "win32" && extension === ".ps1") {
    return spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", command, ...args], options);
  }
  return spawnSync(command, args, options);
}

export function requireFile(file, label = file) {
  if (!existsSync(file)) throw new Error(label + " does not exist: " + file);
  return file;
}
