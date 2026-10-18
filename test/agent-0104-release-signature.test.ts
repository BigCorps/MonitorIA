import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyMonitoriaV104Release } from "../scripts/verify-agent-v104-release.mjs";

const names = [
  "MonitorIA-Setup.exe",
  "MonitorIA-Store-Setup.exe",
  "monitoria-agent-linux-x64.tar.gz",
  "monitoria-agent-linux-arm64.tar.gz",
];

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("signed offline release verifies all four immutable artifacts and refuses tampering", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v104-release-"));
  try {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const trustedFingerprint = digest(publicKey.export({ format: "der", type: "spki" }));
    const publicKeyPath = root + "-trusted-public.pem";
    await writeFile(publicKeyPath, publicKey.export({ format: "pem", type: "spki" }));

    const lines: string[] = [];
    for (const [i, name] of names.entries()) {
      const folder = path.join(root, "rc-artifacts", String(i));
      await mkdir(folder, { recursive: true });
      const file = Buffer.from("original-artifact:" + name);
      await writeFile(path.join(folder, name), file);
      lines.push(digest(file) + "  ./rc-artifacts/" + i + "/" + name);
    }

    const metadata = Buffer.from(JSON.stringify({
      version: "1.0.4", candidate: "rc1", commit: "a".repeat(40),
      publication: false, tagCreated: false, storePublicUrlConfiguredByThisWorkflow: false,
    }));
    await writeFile(path.join(root, "RELEASE-CANDIDATE.json"), metadata);
    lines.push(digest(metadata) + "  ./RELEASE-CANDIDATE.json");
    for (const [i] of names.entries()) {
      const contents = Buffer.from(JSON.stringify({version: "1.0.4", channel: i.toString()}));
      await writeFile(path.join(root, "rc-artifacts", String(i), "MANIFEST-RC.json"), contents);
      lines.push(digest(contents) + "  ./rc-artifacts/" + i + "/MANIFEST-RC.json");
    }

    const sumsPath = path.join(root, "SHA256SUMS.txt");
    const sigPath = path.join(root, "SHA256SUMS.sig");
    const sums = Buffer.from(lines.join("\n") + "\n");
    await writeFile(sumsPath, sums);
    await writeFile(sigPath, sign(null, sums, privateKey));

    const result = await verifyMonitoriaV104Release(root, publicKeyPath, trustedFingerprint);
    assert.equal(result.verifiedArtifacts, 9);
    assert.equal(result.trustedFingerprint, trustedFingerprint);

    await assert.rejects(
      verifyMonitoriaV104Release(root, publicKeyPath, "a".repeat(64)),
      /untrusted_release_public_key/,
    );
    await assert.rejects(
      verifyMonitoriaV104Release(root, publicKeyPath, ""),
      /trusted_release_key_fingerprint_required/,
    );

    const modifiedFile = path.join(root, "rc-artifacts", "0", names[0]!);
    await writeFile(modifiedFile, "tampered");
    await assert.rejects(
      verifyMonitoriaV104Release(root, publicKeyPath, trustedFingerprint),
      /release_artifact_hash_mismatch/,
    );

    await writeFile(modifiedFile, "original-artifact:" + names[0]);
    await writeFile(path.join(root, "RELEASE-CANDIDATE.json"), "tampered release identity");
    await assert.rejects(
      verifyMonitoriaV104Release(root, publicKeyPath, trustedFingerprint),
      /release_artifact_hash_mismatch/,
    );
    await writeFile(path.join(root, "RELEASE-CANDIDATE.json"), metadata);
    await writeFile(sumsPath, Buffer.concat([sums, Buffer.from("additional unsigned content")]));
    await assert.rejects(
      verifyMonitoriaV104Release(root, publicKeyPath, trustedFingerprint),
      /invalid_release_manifest_signature/,
    );
  } finally {
    await rm(root + "-trusted-public.pem", { force: true });
    await rm(root, { recursive: true, force: true });
  }
});
