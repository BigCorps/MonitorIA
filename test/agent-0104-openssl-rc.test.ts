import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyMonitoriaV104Release } from "../scripts/verify-agent-v104-release.mjs";

function command(args: string[], cwd: string) {
  const r = spawnSync("openssl", args, { cwd, encoding: "utf8", timeout: 15_000 });
  assert.equal(r.status, 0, `openssl ${args[0]} failed: ${r.stderr ?? r.error}`);
}
function digest(buffer: Uint8Array) {
  return createHash("sha256").update(buffer).digest("hex");
}

test("OpenSSL Ed25519 RC signing is interoperable with pinned-key offline Node verifier", {
  skip: process.platform === "win32" ? "Linux RC OpenSSL test" : false,
}, async () => {
  const openssl = spawnSync("openssl", ["version"], { encoding: "utf8" });
  assert.equal(openssl.status, 0, "OpenSSL is mandatory for Linux release candidates");

  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-104-openssl-"));
  try {
    const artifacts = path.join(root, "rc-artifacts");
    await mkdir(artifacts, { recursive: true });
    const artifactsList = [
      "windows-247/MonitorIA-Setup.exe",
      "windows-store/MonitorIA-Store-Setup.exe",
      "linux-x64/monitoria-agent-linux-x64.tar.gz",
      "linux-arm64/monitoria-agent-linux-arm64.tar.gz",
    ];
    const manifest: string[] = [];
    for (const [i, item] of artifactsList.entries()) {
      const file = Buffer.from(`test-artifact-${i}-not-for-distribution`);
      const out = path.join(artifacts, item);
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, file);
      manifest.push(`${digest(file)}  ./${item}`);
    }
    const candidateMeta = Buffer.from(JSON.stringify({
      version: "1.0.4", candidate: "rc1", commit: "a".repeat(40),
      publication: false, tagCreated: false, storePublicUrlConfiguredByThisWorkflow: false,
    }));
    await writeFile(path.join(artifacts, "RELEASE-CANDIDATE.json"), candidateMeta);
    manifest.push(`${digest(candidateMeta)}  ./RELEASE-CANDIDATE.json`);
    for (const item of artifactsList) {
      const channel = path.posix.dirname(item);
      const metadata = Buffer.from(JSON.stringify({ version: "1.0.4", channel }));
      await writeFile(path.join(artifacts, channel, "MANIFEST-RC.json"), metadata);
      manifest.push(`${digest(metadata)}  ./${channel}/MANIFEST-RC.json`);
    }
    await writeFile(path.join(artifacts, "SHA256SUMS.txt"), manifest.join("\n") + "\n");

    command(["genpkey", "-algorithm", "Ed25519", "-out", "private.pem"], root);
    command(["pkey", "-in", "private.pem", "-pubout", "-out", "trusted.pem"], root);
    command(["pkey", "-in", "private.pem", "-pubout", "-outform", "DER",
      "-out", "trusted.spki"], root);

    const { readFile } = await import("node:fs/promises");
    const pinned = digest(await readFile(path.join(root, "trusted.spki")));
    command([
      "pkeyutl", "-sign", "-rawin", "-inkey", "private.pem",
      "-in", "rc-artifacts/SHA256SUMS.txt", "-out", "rc-artifacts/SHA256SUMS.sig",
    ], root);
    command([
      "pkeyutl", "-verify", "-rawin", "-pubin", "-inkey", "trusted.pem",
      "-in", "rc-artifacts/SHA256SUMS.txt", "-sigfile", "rc-artifacts/SHA256SUMS.sig",
    ], root);
    assert.equal((await readFile(path.join(artifacts, "SHA256SUMS.sig"))).length, 64);
    assert.equal((await verifyMonitoriaV104Release(
      artifacts, path.join(root, "trusted.pem"), pinned,
    )).verifiedArtifacts, 9);

    const unsignedFile = path.join(artifacts, "windows-247", "unexpected-installer.exe");
    await writeFile(unsignedFile, "unsigned executable must never pass");
    await assert.rejects(
      verifyMonitoriaV104Release(artifacts, path.join(root, "trusted.pem"), pinned),
      /unsigned_release_file/,
    );
    await rm(unsignedFile);
    const link = path.join(artifacts, "linux-x64", "copied-agent.tar.gz");
    await symlink(path.join(artifacts, artifactsList[2]!), link);
    await assert.rejects(
      verifyMonitoriaV104Release(artifacts, path.join(root, "trusted.pem"), pinned),
      /release_symlink_not_allowed/,
    );
    await rm(link);
    assert.equal((await verifyMonitoriaV104Release(
      artifacts, path.join(root, "trusted.pem"), pinned,
    )).verifiedArtifacts, 9);

    await writeFile(path.join(artifacts, artifactsList[2]!), "evil modified Linux package");
    await assert.rejects(
      verifyMonitoriaV104Release(artifacts, path.join(root, "trusted.pem"), pinned),
      /release_artifact_hash_mismatch/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("RC upload requires a consumer-side check independent of the signing step", async () => {
  const { readFile } = await import("node:fs/promises");
  const yaml = await readFile(
    new URL("../.github/workflows/build-release-candidate-v104.yml", import.meta.url),
    "utf8",
  );
  const marker = "Verificação independente e obrigatória da Release Candidate assinada";
  const verification = yaml.indexOf(marker);
  const upload = yaml.indexOf("Publicar manifesto temporário da RC");
  assert.ok(verification > 0 && upload > verification);
  assert.match(yaml.slice(verification, upload), /node scripts\/verify-agent-v104-release\.mjs/);
  assert.match(yaml.slice(verification, upload), /TRUSTED_RELEASE_FINGERPRINT/);
});
