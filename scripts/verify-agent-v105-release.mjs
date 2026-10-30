#!/usr/bin/env node
/**
 * Offline, fail-closed release verification for MonitorIA Agent v1.0.5.
 *
 * Requires a trusted Ed25519 public key AND its independently pinned SHA256
 * SPKI fingerprint. A key supplied only inside the release is not trusted.
 *
 * Usage:
 * node scripts/verify-agent-v105-release.mjs
 *   --root /path/to/release-bundle
 *   --public-key /path/to/trusted-release-public.pem
 *   --fingerprint <64-hex-pinned-fingerprint>
 */
import {
  createHash, createPublicKey, verify as verifySignature,
} from "node:crypto";
import {
  createReadStream,
} from "node:fs";
import { readFile, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED = new Set([
  "MonitorIA-Setup.exe",
  "MonitorIA-Store-Setup.exe",
  "monitoria-agent-linux-x64.tar.gz",
  "monitoria-agent-linux-arm64.tar.gz",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function verifyMonitoriaV105Release(root, publicKeyPath, trustedFingerprint) {
  if (!/^[a-f0-9]{64}$/.test(trustedFingerprint ?? "")) {
    throw new Error("trusted_release_key_fingerprint_required");
  }
  const rootPath = await realpath(root);
  const publicKeyPem = await readFile(publicKeyPath, "utf8");
  const key = createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("release_key_must_be_ed25519");
  const fingerprint = sha256(key.export({ format: "der", type: "spki" }));
  if (fingerprint !== trustedFingerprint) throw new Error("untrusted_release_public_key");

  const sumsBytes = await readFile(path.join(rootPath, "SHA256SUMS.txt"));
  const signature = await readFile(path.join(rootPath, "SHA256SUMS.sig"));
  if (signature.length !== 64 || !verifySignature(null, sumsBytes, key, signature)) {
    throw new Error("invalid_release_manifest_signature");
  }

  const text = sumsBytes.toString("utf8");
  const entries = text.trimEnd().split("\n");
  // Four packages + four per-channel manifests + one release identity.
  // Extra unsigned/unknown files are not part of the supported RC contract.
  if (entries.length !== 9) {
    throw new Error("invalid_release_file_count");
  }
  const seenNames = new Set();
  const seenPaths = new Set();
  const seenRelativePaths = new Set();
  const artifactDirectories = new Set();
  const rootPrefix = rootPath + path.sep;
  for (const entry of entries) {
    const match = entry.match(/^([a-f0-9]{64})  (\.\/[A-Za-z0-9_.\/-]+)$/);
    if (!match) throw new Error("invalid_release_checksum_row");
    const [, digest, rel] = match;
    const normalized = path.posix.normalize(rel);
    if (normalized !== rel.slice(2) || normalized.startsWith("../") || normalized === ".." || rel.includes("//")) {
      throw new Error("unsafe_release_path");
    }
    const filename = path.posix.basename(rel);
    if (REQUIRED.has(filename)) {
      if (seenNames.has(filename)) throw new Error("duplicate_required_release_artifact");
      seenNames.add(filename);
      artifactDirectories.add(path.posix.dirname(rel));
    }
    seenRelativePaths.add(rel);
    const filePath = await realpath(path.resolve(rootPath, rel));
    if (!filePath.startsWith(rootPrefix) || seenPaths.has(filePath)) {
      throw new Error("release_path_escape_or_duplicate");
    }
    seenPaths.add(filePath);
    const stream = createReadStream(filePath);
    const hash = createHash("sha256");
    for await (const chunk of stream) hash.update(chunk);
    if (hash.digest("hex") !== digest) throw new Error("release_artifact_hash_mismatch:" + filename);
  }

  // Exact-file-set gate: signature of the known files is not enough if the
  // downloaded bundle also contains unsigned executables, scripts or
  // symlinks. Reject anything outside the signed inventory.
  const expectedFiles = new Set([
    "SHA256SUMS.txt",
    "SHA256SUMS.sig",
    ...[...seenRelativePaths].map((rel) => rel.slice(2)),
  ]);
  async function checkActualFiles(directory, relative = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const relativeName = relative
        ? relative + "/" + entry.name
        : entry.name;
      if (entry.isSymbolicLink()) throw new Error("release_symlink_not_allowed");
      if (entry.isDirectory()) {
        await checkActualFiles(path.join(directory, entry.name), relativeName);
      } else if (!entry.isFile() || !expectedFiles.has(relativeName)) {
        throw new Error("unsigned_release_file:" + relativeName);
      }
    }
  }
  await checkActualFiles(rootPath);
  if (seenNames.size !== REQUIRED.size) throw new Error("required_release_artifact_missing");
  if (!seenRelativePaths.has("./RELEASE-CANDIDATE.json") ||
      artifactDirectories.size !== REQUIRED.size) {
    throw new Error("required_release_metadata_missing");
  }
  for (const dir of artifactDirectories) {
    const metadataPath = dir + "/MANIFEST-RC.json";
    if (!seenRelativePaths.has(metadataPath)) {
      throw new Error("unsigned_channel_metadata:" + dir);
    }
  }

  // Metadata MUST itself be part of the signed SHA256SUMS, not merely
  // copied adjacent to it. Check the release identity and default-no-publish
  // semantics before accepting the final bundle.
  let metadata;
  try {
    metadata = JSON.parse(await readFile(path.join(rootPath, "RELEASE-CANDIDATE.json"), "utf8"));
  } catch {
    throw new Error("invalid_release_metadata");
  }
  if (metadata?.version !== "1.0.5" ||
      !/^[a-z0-9][a-z0-9._-]{0,20}$/.test(metadata?.candidate ?? "") ||
      !/^[a-f0-9]{40}$/.test(metadata?.commit ?? "") ||
      metadata?.publication !== false ||
      metadata?.tagCreated !== false ||
      metadata?.storePublicUrlConfiguredByThisWorkflow !== false) {
    throw new Error("unexpected_release_identity_or_publication_status");
  }
  return { verifiedArtifacts: seenPaths.size, trustedFingerprint: fingerprint };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const values = Object.fromEntries(
    args.filter((x) => x.startsWith("--")).map((flag) => [flag, args[args.indexOf(flag) + 1]]),
  );
  verifyMonitoriaV105Release(values["--root"], values["--public-key"], values["--fingerprint"])
    .then(({ verifiedArtifacts }) => console.log("MonitorIA v1.0.5: " + verifiedArtifacts + " artefatos verificados."))
    .catch((error) => { console.error("Verificação recusada:", error.message); process.exitCode = 1; });
}
