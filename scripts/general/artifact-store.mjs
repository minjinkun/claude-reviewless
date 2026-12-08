import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveInside, sha256File, writeJson } from "./common.mjs";

export class ArtifactStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.objects = path.join(this.root, "objects");
    this.records = path.join(this.root, "records");
    mkdirSync(this.objects, { recursive: true, mode: 0o700 });
    mkdirSync(this.records, { recursive: true, mode: 0o700 });
    this.byId = new Map();
  }

  capture(artifact, sourceFile, provenance) {
    if (!existsSync(sourceFile) || !lstatSync(sourceFile).isFile()) throw new Error("artifact output is missing: " + artifact.id);
    const stat = lstatSync(sourceFile);
    if (artifact.max_bytes && stat.size > artifact.max_bytes) throw new Error("artifact exceeds max_bytes: " + artifact.id);
    const digest = sha256File(sourceFile);
    const objectPath = path.join(this.objects, digest);
    if (!existsSync(objectPath)) copyFileSync(sourceFile, objectPath);
    const metadata = {
      artifact_id: artifact.id,
      logical_path: artifact.path,
      sha256: digest,
      size: stat.size,
      mode: stat.mode & 0o777,
      object_path: objectPath,
      provenance,
    };
    this.byId.set(artifact.id, metadata);
    writeJson(path.join(this.records, artifact.id + ".json"), metadata);
    return metadata;
  }

  importWorkspaceArtifact(artifact, workspace) {
    const source = resolveInside(workspace, artifact.path);
    return this.capture(artifact, source, { kind: "workspace", model: null, request_ids: [], safety_stop: false, parent_hashes: [] });
  }

  has(id) {
    return this.byId.has(String(id));
  }

  getMetadata(id) {
    return this.byId.get(String(id)) || null;
  }

  read(id) {
    const metadata = this.getMetadata(id);
    if (!metadata) throw new Error("unknown artifact: " + id);
    return readFileSync(metadata.object_path);
  }

  materialize(id, root, logicalPath) {
    const metadata = this.getMetadata(id);
    if (!metadata) throw new Error("unknown artifact: " + id);
    const destination = resolveInside(root, logicalPath);
    mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    copyFileSync(metadata.object_path, destination);
    return destination;
  }

  manifest() {
    return [...this.byId.values()].map((value) => ({ ...value, object_path: path.relative(this.root, value.object_path) }));
  }
}
