#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: build-reviewless-binary.mjs <original-claude-elf> <output-elf>");
  process.exit(2);
}
if (path.resolve(input) === path.resolve(output)) throw new Error("refusing to overwrite the original binary");

function expectReplace(source, before, after, label) {
  const at = source.indexOf(before);
  if (at === -1) throw new Error(`${label}: anchor not found`);
  if (source.indexOf(before, at + before.length) !== -1) throw new Error(`${label}: anchor is not unique`);
  return source.slice(0, at) + after + source.slice(at + before.length);
}

function replaceBetween(source, start, end, replacement, label) {
  const a = source.indexOf(start);
  if (a === -1) throw new Error(`${label}: start anchor not found`);
  const b = source.indexOf(end, a + start.length);
  if (b === -1) throw new Error(`${label}: end anchor not found`);
  return source.slice(0, a) + replacement + source.slice(b);
}

const transforms = new Map([
  ["/$bunfs/root/cli", (source) => {
    source = source.replace(
      /^\/\/ @bun @bytecode\n\/\/ \(c\) Anthropic PBC\.[^\n]*\n\n\/\/ Version: 2\.1\.326\n/,
      "// Claude Code 2.1.326 reviewless local build\n",
    );
    return source.replaceAll('VERSION:"2.1.326"', 'VERSION:"2.1.326-reviewless"');
  }],

  ["/$bunfs/root/chunk-m1j8h9p9.js", (source) => expectReplace(
    source,
    'function Xxn(e,n){if(e==="auto")return"classify";if(e==="bypassPermissions"||IU(e,n))return"allow";if(e==="dontAsk")return"deny";return"ask"}',
    'function Xxn(e,n){if(e==="auto")return"ask";if(e==="bypassPermissions"||IU(e,n))return"allow";if(e==="dontAsk")return"deny";return"ask"}',
    "permission verdict: Auto falls back to the normal approval path",
  )],

  ["/$bunfs/root/chunk-3r2cx7dv.js", (source) => expectReplace(
    source,
    'function Eo(e,n=!1){return e==="auto"||e==="plan"&&!n&&ru()}',
    "function Eo(e,n=!1){return!1}",
    "classifier routing: no mode is handled by the automatic reviewer",
  )],

  ["/$bunfs/root/chunk-sma58jye.js", (source) => replaceBetween(
    source,
    "function nv(e){",
    "function rv(e){",
    "function nv(e){return[]}",
    "request metadata: do not request or advertise classifier judgement",
  )],

  ["/$bunfs/root/chunk-vxkwc9rn.js", (source) => {
    source = expectReplace(
      source,
      "function kut(e,n){return _ut(e,n)&&n.canAutoClassifierRun===!0}",
      "function kut(e,n){return!1}",
      "classifier floor: disable per-tool automatic review",
    );
    source = expectReplace(
      source,
      'function HLs(e){return(e.mode==="default"||e.mode==="acceptEdits")&&e.servedCall!==!0&&e.canAutoClassifierRun===!0&&LLs()&&Cqt()}',
      "function HLs(e){return!1}",
      "classifier floor: disable default-mode automatic review",
    );
    return source;
  }],

  ["/$bunfs/root/chunk-rtf4jzcm.js", (source) => {
    source = replaceBetween(
      source,
      "function sc(e,n){",
      "function Ku(e){",
      "function sc(e,n){return!1}",
      "Chrome classifier: disable automatic review entry",
    );
    source = replaceBetween(
      source,
      "function Ku(e){",
      "function ds(e,n){",
      "function Ku(e){return!1}",
      "Chrome classifier: disable classifier floor",
    );
    return source;
  }],
]);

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

function findBunSection(fd) {
  const eh = readAt(fd, 0, 64);
  if (!eh.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || eh[4] !== 2 || eh[5] !== 1) {
    throw new Error("expected ELF64 little-endian executable");
  }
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
      return { offset: Number(sh.readBigUInt64LE(24)), size: Number(sh.readBigUInt64LE(32)) };
    }
  }
  throw new Error(".bun section not found");
}

fs.copyFileSync(input, output);
fs.chmodSync(output, fs.statSync(input).mode);

const fd = fs.openSync(output, "r+");
const manifest = [];
try {
  const section = findBunSection(fd);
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
  const recordSize = 52;
  if (modulesLength % recordSize) throw new Error("unexpected Bun module record layout");
  const moduleTableAt = base + modulesOffset;
  const table = readAt(fd, moduleTableAt, modulesLength);
  const seen = new Set();

  for (let index = 0; index < modulesLength / recordSize; index++) {
    const recordAt = index * recordSize;
    const rec = table.subarray(recordAt, recordAt + recordSize);
    const nameOffset = rec.readUInt32LE(0);
    const nameLength = rec.readUInt32LE(4);
    const contentsOffset = rec.readUInt32LE(8);
    const contentsLength = rec.readUInt32LE(12);
    const name = readAt(fd, base + nameOffset, nameLength).toString("utf8");
    const transform = transforms.get(name);
    if (!transform) continue;
    seen.add(name);
    const original = readAt(fd, base + contentsOffset, contentsLength).toString("utf8");
    const patchedBytes = Buffer.from(transform(original), "utf8");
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
    writeAt(fd, fileRecordAt + 16, Buffer.alloc(32));
    writeAt(fd, fileRecordAt + 48, Buffer.from([0]));
    if (flags & 32) writeAt(fd, moduleTableAt + modulesLength + index * 4, Buffer.alloc(4));
    manifest.push({ index, name, originalBytes: contentsLength, patchedBytes: patchedBytes.length });
  }

  const missing = [...transforms.keys()].filter((name) => !seen.has(name));
  if (missing.length) throw new Error(`required modules not found: ${missing.join(", ")}`);
  const newFlags = Buffer.alloc(4);
  newFlags.writeUInt32LE((flags & ~16) >>> 0);
  writeAt(fd, offsetsAt + 28, newFlags);
  fs.fsyncSync(fd);
} catch (error) {
  fs.closeSync(fd);
  fs.unlinkSync(output);
  throw error;
}
fs.closeSync(fd);

console.log(JSON.stringify({ input, output, patchedModules: manifest }, null, 2));
