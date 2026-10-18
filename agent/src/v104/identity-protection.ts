import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { readFile } from "node:fs/promises";

/**
 * Camada EXCLUSIVA da chave privada 1.0.4, sem alterar o vault, RTSP ou
 * token da 1.0.3. Evita que copiar somente /var/lib/monitoria (inclusive
 * machine.key) produza uma chave utilizável em outro Linux.
 *
 * O machine-id é um identificador do SO, NÃO um segredo de hardware.
 * Administradores privilegiados podem copiá-lo/cloná-lo. Para resistência
 * forte contra clone integral de máquina é necessário TPM2/attestation
 * compatível e autorizado; esta camada não promete isso.
 */
const PREFIX = "v104-linux-machine-id:";
const CONTEXT = Buffer.from("monitoria-agent-v104-installation-private-key");
const SALT_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MACHINE_ID = /^[0-9a-f]{32}$/i;

export interface InstallationSecretVault {
  seal(value: string): Promise<string>;
  open(value: string): Promise<string>;
}

export function normalizeLinuxMachineId(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!MACHINE_ID.test(value) || /^0{32}$/.test(value)) {
    throw new Error("linux_machine_id_unavailable");
  }
  return value;
}

export async function readLinuxMachineId(): Promise<string> {
  for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      return normalizeLinuxMachineId(await readFile(file, "utf8"));
    } catch {
      // Distros minimalistas podem não ter um dos arquivos.
    }
  }
  throw new Error("linux_machine_id_unavailable");
}

function keyForLinuxMachine(machineId: string, salt: Buffer): Buffer {
  const id = Buffer.from(normalizeLinuxMachineId(machineId), "hex");
  return Buffer.from(hkdfSync("sha256", id, salt, CONTEXT, 32));
}

export function sealLinuxInstallationIdentity(
  privateKeyPem: string,
  machineId: string,
): string {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyForLinuxMachine(machineId, salt), iv);
  cipher.setAAD(CONTEXT);
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(privateKeyPem, "utf8")),
    cipher.final(),
  ]);
  return PREFIX + Buffer.concat([
    salt, iv, cipher.getAuthTag(), encrypted,
  ]).toString("base64url");
}

export function revealLinuxInstallationIdentity(
  protectedValue: string,
  machineId: string,
): string {
  if (!protectedValue.startsWith(PREFIX)) throw new Error("v104_linux_binding_missing");
  const encoded = protectedValue.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error("invalid_linux_binding");
  const payload = Buffer.from(encoded, "base64url");
  if (payload.toString("base64url") !== encoded ||
    payload.byteLength < SALT_BYTES + IV_BYTES + TAG_BYTES + 1)
    throw new Error("invalid_linux_binding");
  const salt = payload.subarray(0, SALT_BYTES);
  const iv = payload.subarray(SALT_BYTES, SALT_BYTES + IV_BYTES);
  const tag = payload.subarray(SALT_BYTES + IV_BYTES, SALT_BYTES + IV_BYTES + TAG_BYTES);
  const ciphertext = payload.subarray(SALT_BYTES + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", keyForLinuxMachine(machineId, salt), iv);
  decipher.setAAD(CONTEXT);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("linux_installation_identity_not_on_this_host");
  }
}

export async function protectInstallationPrivateKey(
  privateKeyPem: string,
  vault: InstallationSecretVault,
  platform = process.platform,
  machineIdProvider: () => Promise<string> = readLinuxMachineId,
): Promise<string> {
  const payload = platform === "linux"
    ? sealLinuxInstallationIdentity(privateKeyPem, await machineIdProvider())
    : privateKeyPem;
  return vault.seal(payload);
}

export async function revealInstallationPrivateKey(
  encrypted: string,
  vault: InstallationSecretVault,
  platform = process.platform,
  machineIdProvider: () => Promise<string> = readLinuxMachineId,
): Promise<string> {
  const value = await vault.open(encrypted);
  return platform === "linux"
    ? revealLinuxInstallationIdentity(value, await machineIdProvider())
    : value;
}
