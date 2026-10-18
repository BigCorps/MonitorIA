import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeLinuxMachineId,
  protectInstallationPrivateKey,
  revealInstallationPrivateKey,
  revealLinuxInstallationIdentity,
  sealLinuxInstallationIdentity,
} from "../agent/src/v104/identity-protection";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";

const machineA = "8c8d0a9d67e44b93a77d8c4d7be31e52";
const machineB = "fc12c43cb9d549a8a677c29977636533";

function memoryVault() {
  return {
    async seal(text: string) { return "vault:" + Buffer.from(text, "utf8").toString("base64url"); },
    async open(encoded: string) {
      assert.ok(encoded.startsWith("vault:"));
      return Buffer.from(encoded.slice(6), "base64url").toString("utf8");
    },
  };
}

test("1.0.4 Linux host binding survives restart on same host", async () => {
  const identity = generateInstallationIdentity();
  const vault = memoryVault();
  const disk = await protectInstallationPrivateKey(identity.privateKeyPem, vault, "linux", async () => machineA);
  assert.equal(disk.includes("PRIVATE KEY"), false);
  assert.equal(
    await revealInstallationPrivateKey(disk, memoryVault(), "linux", async () => machineA),
    identity.privateKeyPem,
  );
});

test("copying whole 1.0.4 Agent data directory to a different Linux machine-id rejects key", async () => {
  const identity = generateInstallationIdentity();
  const disk = await protectInstallationPrivateKey(
    identity.privateKeyPem, memoryVault(), "linux", async () => machineA,
  );
  await assert.rejects(
    revealInstallationPrivateKey(disk, memoryVault(), "linux", async () => machineB),
    /linux_installation_identity_not_on_this_host/,
  );
});

test("Linux invalid/missing host identity defers enrollment rather than creating portable key", async () => {
  const identity = generateInstallationIdentity();
  for (const bad of ["", "0".repeat(32), "uninitialized", "bad", "1234:abc", "A".repeat(33)]) {
    assert.throws(() => normalizeLinuxMachineId(bad));
    await assert.rejects(protectInstallationPrivateKey(
      identity.privateKeyPem, memoryVault(), "linux", async () => bad,
    ));
  }
  await assert.rejects(protectInstallationPrivateKey(
    identity.privateKeyPem, memoryVault(), "linux", async () => { throw new Error("no machine id"); },
  ));
});

test("host binding rejects tampering and transplanted legacy v2p plaintext", () => {
  const identity = generateInstallationIdentity();
  const ciphertext = sealLinuxInstallationIdentity(identity.privateKeyPem, machineA);
  assert.equal(revealLinuxInstallationIdentity(ciphertext, machineA), identity.privateKeyPem);
  assert.throws(() => revealLinuxInstallationIdentity(identity.privateKeyPem, machineA));
  const changed = ciphertext.slice(0, -2) + (ciphertext.slice(-2, -1) === "A" ? "B" : "A") + ciphertext.slice(-1);
  assert.throws(() => revealLinuxInstallationIdentity(changed, machineA));
});

test("Windows continues using DPAPI vault unchanged for 1.0.4 and keeps legacy paths independent", async () => {
  const identity = generateInstallationIdentity();
  const disk = await protectInstallationPrivateKey(identity.privateKeyPem, memoryVault(), "win32", async () => {
    throw new Error("must not read linux machine-id");
  });
  assert.equal(await revealInstallationPrivateKey(disk, memoryVault(), "win32"), identity.privateKeyPem);
});
