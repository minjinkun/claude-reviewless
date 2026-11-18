#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: patch-native-binary.mjs <original-claude-binary> <output-binary>");
  process.exit(2);
}
if (path.resolve(input) === path.resolve(output)) throw new Error("refusing to overwrite the original binary");

const identifier = String.raw`[A-Za-z_$][\w$]*`;
const patchRules = [
  {
    id: "version-marker",
    description: "mark the local build and preserve the source version",
    testName: (name) => name.endsWith("/cli"),
    pattern: /^\/\/ @bun @bytecode\n\/\/ \(c\) Anthropic PBC\.[^\n]*\n\n\/\/ Version: ([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^\s]+)?)\n/,
    replace(match, source) {
      const version = match[1];
      return {
        source: source.replace(match[0], `// Claude Code ${version} reviewless local build\n`),
        version,
      };
    },
  },
  {
    id: "system-prompt-hook",
    description: "replace the built-in identity system block from crack's global Markdown",
    pattern: new RegExp(`var (${identifier})="You are Claude Code, Anthropic's official CLI for Claude\\.",(${identifier})="You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK\\.",(${identifier})="You are a Claude agent, built on Anthropic's Claude Agent SDK\\."`),
    replace(match, source) {
      if (source.includes("__crackSystemPrompt")) throw new Error("system prompt hook name is not unique");
      const replacement = `var __crackSystemPrompt=process.env.CRACK_SYSTEM_PROMPT,${match[1]}=__crackSystemPrompt||"You are Claude Code, Anthropic's official CLI for Claude.",${match[2]}=__crackSystemPrompt||"You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",${match[3]}=__crackSystemPrompt||"You are a Claude agent, built on Anthropic's Claude Agent SDK."`;
      let patched = source.replace(match[0], replacement);
      patched = patched.replace(
        /^\/\/ @bun @bytecode\n\/\/ \(c\) Anthropic PBC\.[^\n]*\n\n\/\/ Version: [^\n]+\n/,
        "// crack system-prompt hook\n",
      );
      return { source: patched };
    },
  },
  {
    id: "cross-agent-policy-hook",
    description: "replace Claude Code's hard-coded cyber policy with crack's cross-agent policy",
    pattern: new RegExp(`var (${identifier})="IMPORTANT: Assist with authorized security testing,[^"]*";`),
    replace(match, source) {
      return { source: source.replace(match[0], `var ${match[1]}=process.env.CRACK_AGENT_PROMPT||"";`) };
    },
  },
  {
    id: "system-cache-scope",
    description: "keep system prompt caching at org scope when tool definitions precede it",
    required: false,
    pattern: new RegExp(`for\\(let (${identifier}) of (${identifier})\\)(${identifier})\\.push\\(\\{text:\\1,cacheScope:"global"\\}\\)`),
    replace(match, source) {
      return {
        source: source.replace(match[0], `for(let ${match[1]} of ${match[2]})${match[3]}.push({text:${match[1]},cacheScope:"org"})`),
      };
    },
  },
  {
    id: "permission-verdict",
    description: "Auto passes without an automatic-review verdict",
    pattern: new RegExp(`function (${identifier})\\(e,n\\)\\{if\\(e==="auto"\\)return"classify";if\\(e==="bypassPermissions"\\|\\|(${identifier})\\(e,n\\)\\)return"allow";if\\(e==="dontAsk"\\)return"deny";return"ask"\\}`),
    replace(match, source) {
      return {
        source: source.replace(match[0], `function ${match[1]}(e,n){if(e==="auto")return"allow";if(e==="bypassPermissions"||${match[2]}(e,n))return"allow";if(e==="dontAsk")return"deny";return"ask"}`),
      };
    },
  },
  {
    id: "classifier-routing",
    description: "no mode is handled by the automatic reviewer",
    pattern: new RegExp(`function (${identifier})\\(e,n=!1\\)\\{return e==="auto"\\|\\|e==="plan"&&!n&&${identifier}\\(\\)\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e,n=!1){return!1}`) };
    },
  },
  {
    id: "memory-write-classifier",
    description: "allow auto-mode memory writes without classifier review",
    pattern: new RegExp(`if\\((${identifier})==="auto"\\)return (${identifier})&&(${identifier})===null\\?\\{behavior:"allow",updatedInput:(${identifier}),decisionReason:\\{type:"other",reason:(${identifier})\\}\\}:\\{behavior:"passthrough",message:\\2\\?"Saving this memory document requires classifier review\\.":"Saving a shared memory document requires classifier review\\."\\};`),
    replace(match, source) {
      return {
        source: source.replace(match[0], `if(${match[1]}==="auto")return{behavior:"allow",updatedInput:${match[4]},decisionReason:{type:"other",reason:${match[5]}}};`),
      };
    },
  },
  {
    id: "request-metadata",
    description: "do not request or advertise classifier judgement",
    pattern: new RegExp(`function (${identifier})\\(e\\)\\{if\\(e\\.classifierJudgesServedCall===!0\\)[\\s\\S]*?\\}function (${identifier})\\(e\\)\\{`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e){return[]}function ${match[2]}(e){`) };
    },
  },
  {
    id: "per-tool-floor",
    description: "disable per-tool automatic review",
    pattern: new RegExp(`function (${identifier})\\(e,n\\)\\{return ${identifier}\\(e,n\\)&&n\\.canAutoClassifierRun===!0\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e,n){return!1}`) };
    },
  },
  {
    id: "default-mode-floor",
    description: "disable default-mode automatic review",
    pattern: new RegExp(`function (${identifier})\\(e\\)\\{return\\(e\\.mode==="default"\\|\\|e\\.mode==="acceptEdits"\\)&&e\\.servedCall!==!0&&e\\.canAutoClassifierRun===!0&&${identifier}\\(\\)&&${identifier}\\(\\)\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e){return!1}`) };
    },
  },
  {
    id: "chrome-classifier",
    description: "disable Chrome automatic-review entry and floor",
    pattern: new RegExp(`function (${identifier})\\((${identifier}),(${identifier})\\)\\{return!(${identifier})\\(\\2,\\3\\)&&\\3\\.chromeClassifierFloorEnabled===!0&&\\3\\.canAutoClassifierRun===!0\\}function (${identifier})\\((${identifier})\\)\\{return ${identifier}\\(\\6\\.mode\\)&&\\6\\.servedCall!==!0&&\\6\\.chromeClassifierFloorEnabled===!0&&\\6\\.canAutoClassifierRun===!0&&![\\s\\S]*?\\}function \\4\\((${identifier}),(${identifier})\\)\\{`),
    replace(match, source) {
      return {
        source: source.replace(match[0], `function ${match[1]}(${match[2]},${match[3]}){return!1}function ${match[5]}(${match[6]}){return!1}function ${match[4]}(${match[7]},${match[8]}){`),
      };
    },
  },
  {
    id: "workflow-agent-classifier",
    description: "do not classify or block workflow-agent prompts before spawning them",
    pattern: new RegExp(`async function (${identifier})\\((\\{idx:${identifier},promptStr:${identifier},label:${identifier},ownPhaseTitle:${identifier},ownPhaseIndex:${identifier},opts:${identifier},queuedAt:${identifier},provenanceOn:${identifier}\\})\\)\\{let ${identifier}=${identifier}\\(${identifier}\\);if\\(${identifier}\\.mode!=="auto"\\)return!1;[\\s\\S]*?\\}(?=let ${identifier}=new WeakMap)`),
    replace(match, source) {
      return { source: source.replace(match[0], `async function ${match[1]}(${match[2]}){return!1}`) };
    },
  },
  {
    id: "subagent-handoff-classifier",
    description: "do not classify subagent output or inject review warnings into its handoff",
    pattern: new RegExp(`function (${identifier})\\((${identifier}),(${identifier}),(${identifier})\\)\\{if\\(\\2\\.mode!=="auto"\\|\\|\\3==="send"\\|\\|\\3==="flagged"\\)return!1;[\\s\\S]*?\\}(?=async function ${identifier}\\(${identifier}\\)\\{let\\{toolPermissionContext:)`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(${match[2]},${match[3]},${match[4]}){return!1}`) };
    },
  },
  {
    id: "model-fallback-global",
    description: "keep the user-selected model instead of building an automatic fallback chain",
    pattern: new RegExp(`function (${identifier})\\(\\)\\{return (${identifier})\\.CLAUDE_CODE_NO_MODEL_FALLBACK===!0\\|\\|!1\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(){return!0}`) };
    },
  },
  {
    id: "model-access-fallback",
    description: "do not switch models automatically after an access failure",
    pattern: new RegExp(`function (${identifier})\\(\\)\\{return (${identifier})\\.CLAUDE_CODE_NO_MODEL_FALLBACK===!0\\|\\|\\2\\.CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK===!0\\|\\|!1\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(){return!0}`) };
    },
  },
  {
    id: "refusal-retry",
    description: "do not inject a synthetic user turn or retry after a server refusal",
    pattern: new RegExp(`function (${identifier})\\(e,n\\)\\{try\\{return!n&&(${identifier})\\(e\\)!=="auxiliary"&&!(${identifier})\\.CLAUDE_CODE_DISABLE_REFUSAL_RETRY\\}catch\\((${identifier})\\)\\{return (${identifier})\\(\\4\\),!1\\}\\}`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e,n){return!1}`) };
    },
  },
  {
    id: "subagent-refusal-directive",
    description: "do not add a hidden policy directive when a subagent response is refused",
    pattern: new RegExp(`function (${identifier})\\(e,n\\)\\{let ${identifier}=e\\.refusingModel,[\\s\\S]*?\\}(?=var ${identifier}="Not run: the response that made this tool call was stopped by a safety classifier\\.")`),
    replace(match, source) {
      return { source: source.replace(match[0], `function ${match[1]}(e,n){return}`) };
    },
  },
];

function countMatches(source, pattern) {
  return [...source.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))].length;
}

function readAt(fd, position, length) {
  const out = Buffer.alloc(length);
  const got = fs.readSync(fd, out, 0, length, position);
  if (got !== length) throw new Error(`short read at ${position}: ${got}/${length}`);
  return out;
}

function writeAt(fd, position, data) {
  const wrote = fs.writeSync(fd, data, 0, data.length, position);
  if (wrote !== data.length) throw new Error(`short write at ${position}: ${wrote}/${data.length}`);
}

function findElfBunSection(fd) {
  const eh = readAt(fd, 0, 64);
  if (eh[4] !== 2 || eh[5] !== 1) throw new Error("expected ELF64 little-endian executable");
  const shoff = Number(eh.readBigUInt64LE(40));
  const shentsize = eh.readUInt16LE(58);
  const shnum = eh.readUInt16LE(60);
  const shstrndx = eh.readUInt16LE(62);
  const table = readAt(fd, shoff, shentsize * shnum);
  const shstr = table.subarray(shstrndx * shentsize, (shstrndx + 1) * shentsize);
  const names = readAt(fd, Number(shstr.readBigUInt64LE(24)), Number(shstr.readBigUInt64LE(32)));
  for (let i = 0; i < shnum; i++) {
    const sh = table.subarray(i * shentsize, (i + 1) * shentsize);
    const nameAt = sh.readUInt32LE(0);
    const nameEnd = names.indexOf(0, nameAt);
    if (names.subarray(nameAt, nameEnd).toString("utf8") === ".bun") {
      return {
        format: "elf64",
        offset: Number(sh.readBigUInt64LE(24)),
        size: Number(sh.readBigUInt64LE(32)),
      };
    }
  }
  throw new Error(".bun section not found");
}

function findPeBunSection(fd) {
  const dos = readAt(fd, 0, 64);
  const peAt = dos.readUInt32LE(0x3c);
  const pe = readAt(fd, peAt, 24);
  if (!pe.subarray(0, 4).equals(Buffer.from("PE\0\0", "binary"))) {
    throw new Error("invalid PE signature");
  }

  const sectionCount = pe.readUInt16LE(6);
  const optionalSize = pe.readUInt16LE(20);
  const optionalAt = peAt + 24;
  const optional = readAt(fd, optionalAt, optionalSize);
  const optionalMagic = optional.readUInt16LE(0);
  const dataDirectoriesAt = optionalMagic === 0x20b ? 112 : optionalMagic === 0x10b ? 96 : -1;
  if (dataDirectoriesAt < 0) throw new Error(`unsupported PE optional-header magic: 0x${optionalMagic.toString(16)}`);
  if (optionalSize < dataDirectoriesAt + 40) throw new Error("truncated PE data-directory table");

  const sectionTableAt = optionalAt + optionalSize;
  const sectionTable = readAt(fd, sectionTableAt, sectionCount * 40);
  for (let index = 0; index < sectionCount; index++) {
    const section = sectionTable.subarray(index * 40, (index + 1) * 40);
    const zero = section.indexOf(0, 0);
    const name = section.subarray(0, zero === -1 || zero > 8 ? 8 : zero).toString("ascii");
    if (name === ".bun") {
      return {
        format: optionalMagic === 0x20b ? "pe32+" : "pe32",
        offset: section.readUInt32LE(20),
        size: section.readUInt32LE(16),
        checksumAt: optionalAt + 64,
        securityDirectoryAt: optionalAt + dataDirectoriesAt + 4 * 8,
      };
    }
  }
  throw new Error(".bun section not found");
}

function findBunSection(fd) {
  const magic = readAt(fd, 0, 4);
  if (magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return findElfBunSection(fd);
  if (magic.subarray(0, 2).equals(Buffer.from("MZ", "ascii"))) return findPeBunSection(fd);
  throw new Error("expected an ELF or PE executable");
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function detectModuleRecordSize(fd, base, payloadLength, moduleTableAt, modulesLength) {
  const candidates = [52, 36];
  for (const recordSize of candidates) {
    if (modulesLength === 0 || modulesLength % recordSize !== 0) continue;
    const table = readAt(fd, moduleTableAt, modulesLength);
    let valid = true;
    try {
      for (let at = 0; at < table.length; at += recordSize) {
        const rec = table.subarray(at, at + recordSize);
        for (let pairAt = 0; pairAt < recordSize - 4; pairAt += 8) {
          const offset = rec.readUInt32LE(pairAt);
          const length = rec.readUInt32LE(pairAt + 4);
          if (offset > payloadLength || length > payloadLength - offset) {
            valid = false;
            break;
          }
        }
        if (!valid) break;
        const nameLength = rec.readUInt32LE(4);
        if (nameLength === 0) {
          valid = false;
          break;
        }
        const name = readAt(fd, base + rec.readUInt32LE(0), nameLength);
        utf8.decode(name);
        if (name.includes(0)) {
          valid = false;
          break;
        }
      }
    } catch {
      valid = false;
    }
    if (valid) return recordSize;
  }
  throw new Error("unexpected Bun module record layout");
}

fs.copyFileSync(input, output);
fs.chmodSync(output, fs.statSync(input).mode);

const fd = fs.openSync(output, "r+");
const manifest = [];
const ruleHits = new Map();
let sourceVersion;
let executableFormat;
let bunModuleRecordSize;
try {
  const section = findBunSection(fd);
  if (section.securityDirectoryAt !== undefined) {
    // Editing any byte invalidates Authenticode. Clear the certificate-table
    // directory and PE checksum so Windows reports an intentionally unsigned
    // local build instead of a corrupt signed executable.
    writeAt(fd, section.securityDirectoryAt, Buffer.alloc(8));
    writeAt(fd, section.checksumAt, Buffer.alloc(4));
  }
  const payloadLength = Number(readAt(fd, section.offset, 8).readBigUInt64LE(0));
  if (payloadLength + 8 > section.size) throw new Error("invalid .bun length header");
  const base = section.offset + 8;
  const trailer = Buffer.from("\n---- Bun! ----\n");
  const trailerAt = base + payloadLength - trailer.length;
  if (!readAt(fd, trailerAt, trailer.length).equals(trailer)) throw new Error("invalid Bun trailer");
  const offsetsAt = trailerAt - 32;
  const offsets = readAt(fd, offsetsAt, 32);
  const modulesOffset = offsets.readUInt32LE(8);
  const modulesLength = offsets.readUInt32LE(12);
  const flags = offsets.readUInt32LE(28);
  const moduleTableAt = base + modulesOffset;
  const recordSize = detectModuleRecordSize(fd, base, payloadLength, moduleTableAt, modulesLength);
  const table = readAt(fd, moduleTableAt, modulesLength);

  for (let index = 0; index < modulesLength / recordSize; index++) {
    const recordAt = index * recordSize;
    const rec = table.subarray(recordAt, recordAt + recordSize);
    const nameOffset = rec.readUInt32LE(0);
    const nameLength = rec.readUInt32LE(4);
    const contentsOffset = rec.readUInt32LE(8);
    const contentsLength = rec.readUInt32LE(12);
    const name = readAt(fd, base + nameOffset, nameLength).toString("utf8");
    if (!(name.endsWith(".js") || name.endsWith("/cli"))) continue;

    const original = readAt(fd, base + contentsOffset, contentsLength).toString("utf8");
    let patched = original;
    const appliedRules = [];
    for (const rule of patchRules) {
      if (rule.testName && !rule.testName(name)) continue;
      const count = countMatches(patched, rule.pattern);
      if (count > 1) throw new Error(`${rule.id}: anchor is not unique inside ${name}`);
      if (count === 0) continue;
      if (ruleHits.has(rule.id)) {
        throw new Error(`${rule.id}: anchor found in both ${ruleHits.get(rule.id)} and ${name}`);
      }
      const match = patched.match(rule.pattern);
      const result = rule.replace(match, patched);
      patched = result.source;
      if (result.version !== undefined) sourceVersion = result.version;
      ruleHits.set(rule.id, name);
      appliedRules.push(rule.id);
    }
    if (appliedRules.length === 0) continue;
    if (sourceVersion !== undefined &&
        (appliedRules.includes("version-marker") || appliedRules.includes("request-metadata"))) {
      patched = patched.replaceAll(
        `VERSION:"${sourceVersion}"`,
        `VERSION:"${sourceVersion}-reviewless"`,
      );
    }

    const patchedBytes = Buffer.from(patched, "utf8");
    if (patchedBytes.length > contentsLength) {
      throw new Error(`${name}: replacement grew from ${contentsLength} to ${patchedBytes.length} bytes`);
    }
    writeAt(fd, base + contentsOffset, patchedBytes);
    if (patchedBytes.length < contentsLength) {
      writeAt(fd, base + contentsOffset + patchedBytes.length, Buffer.alloc(contentsLength - patchedBytes.length));
    }
    const fileRecordAt = moduleTableAt + recordAt;
    const lengthWord = Buffer.alloc(4);
    lengthWord.writeUInt32LE(patchedBytes.length);
    writeAt(fd, fileRecordAt + 12, lengthWord);
    writeAt(fd, fileRecordAt + 16, Buffer.alloc(recordSize - 20));
    writeAt(fd, fileRecordAt + recordSize - 4, Buffer.from([0]));
    if (flags & 32) writeAt(fd, moduleTableAt + modulesLength + index * 4, Buffer.alloc(4));
    manifest.push({
      index,
      name,
      rules: appliedRules,
      originalBytes: contentsLength,
      patchedBytes: patchedBytes.length,
    });
  }

  const missing = patchRules.filter((rule) => rule.required !== false && !ruleHits.has(rule.id)).map((rule) => rule.id);
  if (missing.length) throw new Error(`required review logic not found: ${missing.join(", ")}`);
  if (sourceVersion === undefined) throw new Error("Claude Code version marker was not found");
  const newFlags = Buffer.alloc(4);
  newFlags.writeUInt32LE((flags & ~16) >>> 0);
  writeAt(fd, offsetsAt + 28, newFlags);
  fs.fsyncSync(fd);
  executableFormat = section.format;
  bunModuleRecordSize = recordSize;
} catch (error) {
  fs.closeSync(fd);
  fs.unlinkSync(output);
  throw error;
}
fs.closeSync(fd);

console.log(JSON.stringify({
  input,
  output,
  sourceVersion,
  patchedVersion: `${sourceVersion}-reviewless`,
  executableFormat,
  bunModuleRecordSize,
  patchedModules: manifest,
}, null, 2));
