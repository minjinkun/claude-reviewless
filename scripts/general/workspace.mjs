import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { WORKSPACE_EXCLUDES, resolveInside, sha256, safeRelative } from "./common.mjs";

function inside(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
}

export function copyWorkspace(sourceRoot, destinationRoot) {
  const source = path.resolve(sourceRoot);
  const destination = path.resolve(destinationRoot);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  let files = 0;
  let bytes = 0;
  function walk(sourceDirectory, destinationDirectory) {
    for (const entry of readdirSync(sourceDirectory, { withFileTypes: true })) {
      if (WORKSPACE_EXCLUDES.has(entry.name)) continue;
      const sourcePath = path.join(sourceDirectory, entry.name);
      const destinationPath = path.join(destinationDirectory, entry.name);
      if (sourcePath === destination || destination.startsWith(sourcePath + path.sep)) continue;
      const stat = lstatSync(sourcePath);
      if (entry.isDirectory()) {
        mkdirSync(destinationPath, { recursive: true, mode: stat.mode & 0o777 });
        walk(sourcePath, destinationPath);
      } else if (entry.isFile()) {
        mkdirSync(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
        copyFileSync(sourcePath, destinationPath);
        files += 1;
        bytes += stat.size;
      } else if (entry.isSymbolicLink()) {
        const target = readlinkSync(sourcePath);
        const resolvedTarget = path.resolve(path.dirname(sourcePath), target);
        if (!inside(source, resolvedTarget)) throw new Error("workspace symlink escapes root: " + path.relative(source, sourcePath));
        symlinkSync(target, destinationPath, statSync(resolvedTarget).isDirectory() ? "dir" : "file");
      }
    }
  }
  walk(source, destination);
  return { files, bytes };
}

export function snapshotWorkspace(root, maximumFiles = 10000) {
  const base = path.resolve(root);
  const files = {};
  let count = 0;
  let truncated = false;
  function walk(directory, relative) {
    if (truncated) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (WORKSPACE_EXCLUDES.has(entry.name)) continue;
      const childRelative = relative ? path.join(relative, entry.name) : entry.name;
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(child, childRelative);
      else if (entry.isFile()) {
        count += 1;
        if (count > maximumFiles) {
          truncated = true;
          return;
        }
        const stat = lstatSync(child);
        files[childRelative.split(path.sep).join("/")] = {
          size: stat.size,
          sha256: sha256(readFileSync(child)),
          mode: stat.mode & 0o777,
        };
      }
    }
  }
  walk(base, "");
  return { files, truncated };
}

export function workspaceDelta(before, after) {
  const changes = [];
  const names = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  for (const name of [...names].sort()) {
    const left = before.files[name];
    const right = after.files[name];
    if (!left) changes.push({ path: name, kind: "created", ...right });
    else if (!right) changes.push({ path: name, kind: "deleted", ...left });
    else if (left.sha256 !== right.sha256 || left.mode !== right.mode) changes.push({ path: name, kind: "modified", ...right });
  }
  return { changes, truncated: before.truncated || after.truncated };
}

export function publishArtifacts({ artifacts, artifactStore, workspace, originalSnapshot }) {
  const candidates = [];
  for (const artifact of artifacts) {
    if (artifact.role !== "deliverable") continue;
    if (!safeRelative(artifact.path)) throw new Error("unsafe publish path: " + artifact.path);
    const metadata = artifactStore.getMetadata(artifact.id);
    if (!metadata) throw new Error("cannot publish missing artifact: " + artifact.id);
    const destination = resolveInside(workspace, artifact.path);
    const initial = originalSnapshot.files[artifact.path] || null;
    if (existsSync(destination)) {
      const destinationStat = lstatSync(destination);
      if (!destinationStat.isFile()) throw new Error("publish destination is not a regular file: " + artifact.path);
      const current = { size: destinationStat.size, sha256: sha256(readFileSync(destination)) };
      if (!initial || current.sha256 !== initial.sha256 || current.size !== initial.size) throw new Error("workspace changed during run: " + artifact.path);
    } else if (initial) {
      throw new Error("workspace file disappeared during run: " + artifact.path);
    }
    candidates.push({ artifact, metadata, destination });
  }
  const transaction = process.pid + "-" + Math.random().toString(16).slice(2);
  try {
    for (const candidate of candidates) {
      mkdirSync(path.dirname(candidate.destination), { recursive: true, mode: 0o700 });
      candidate.temporary = candidate.destination + ".crack-publish-" + transaction;
      candidate.backup = candidate.destination + ".crack-backup-" + transaction;
      writeFileSync(candidate.temporary, readFileSync(candidate.metadata.object_path), { mode: candidate.metadata.mode || 0o600 });
    }
  } catch (error) {
    for (const candidate of candidates) if (candidate.temporary && existsSync(candidate.temporary)) unlinkSync(candidate.temporary);
    throw error;
  }
  const committed = [];
  try {
    for (const candidate of candidates) {
      candidate.hadOriginal = existsSync(candidate.destination);
      if (candidate.hadOriginal) renameSync(candidate.destination, candidate.backup);
      try {
        renameSync(candidate.temporary, candidate.destination);
      } catch (error) {
        if (candidate.hadOriginal && existsSync(candidate.backup)) renameSync(candidate.backup, candidate.destination);
        throw error;
      }
      committed.push(candidate);
    }
  } catch (error) {
    for (const candidate of committed.reverse()) {
      if (existsSync(candidate.destination)) unlinkSync(candidate.destination);
      if (candidate.hadOriginal && existsSync(candidate.backup)) renameSync(candidate.backup, candidate.destination);
    }
    for (const candidate of candidates) {
      if (existsSync(candidate.temporary)) unlinkSync(candidate.temporary);
      if (existsSync(candidate.backup) && !existsSync(candidate.destination)) renameSync(candidate.backup, candidate.destination);
    }
    throw error;
  }
  for (const candidate of candidates) {
    try { if (existsSync(candidate.backup)) unlinkSync(candidate.backup); } catch { /* publication already committed */ }
  }
  return candidates.map(({ artifact, metadata }) => ({ id: artifact.id, path: artifact.path, sha256: metadata.sha256, size: metadata.size }));
}
