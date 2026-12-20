import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const VMPAY_API_KEY_MAX_LENGTH = 2048;

export function parseVmpayApiKey(input: unknown): string | null {
  if (typeof input !== "string" || input.length > VMPAY_API_KEY_MAX_LENGTH ||
      /[\p{Cc}\p{Cf}]/u.test(input)) return null;
  const key = input.trim();
  return key && !/\s/u.test(key) && Buffer.byteLength(key, "utf8") <= VMPAY_API_KEY_MAX_LENGTH
    ? key : null;
}

function keyBytes(material: string | undefined): Buffer {
  if (!material) throw new Error("vmpay_vault_unavailable");
  const key = Buffer.from(material, "base64");
  if (key.length !== 32 || key.toString("base64") !== material)
    throw new Error("vmpay_vault_unavailable");
  return key;
}

export function hasVmpayVault(material: string | undefined): boolean {
  try { keyBytes(material); return true; } catch { return false; }
}

function aad(organizationId: string): Buffer {
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(organizationId))
    throw new Error("vmpay_scope_invalid");
  return Buffer.from("monitoria:vmpay:api-key:v1:" + organizationId.toLowerCase());
}

export function encryptVmpayApiKey(organizationId: string, input: string, material: string): string {
  const key = parseVmpayApiKey(input);
  if (!key) throw new Error("vmpay_key_invalid");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(material), iv);
  cipher.setAAD(aad(organizationId));
  const ciphertext = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url")].join(".");
}

/** Future authorized worker only; never use for dashboard presentation. */
export function decryptVmpayApiKey(organizationId: string, envelope: string, material: string): string {
  const fields = envelope.split(".");
  if (fields.length !== 4 || fields[0] !== "v1" ||
      fields.slice(1).some(s => !/^[A-Za-z0-9_-]+$/.test(s)))
    throw new Error("vmpay_envelope_invalid");
  const [iv, tag, ciphertext] = fields.slice(1).map(s => Buffer.from(s, "base64url"));
  if (iv!.length !== 12 || tag!.length !== 16 || !ciphertext!.length ||
      ciphertext!.length > VMPAY_API_KEY_MAX_LENGTH)
    throw new Error("vmpay_envelope_invalid");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(material), iv!);
  decipher.setAAD(aad(organizationId));
  decipher.setAuthTag(tag!);
  const value = Buffer.concat([decipher.update(ciphertext!), decipher.final()]).toString("utf8");
  if (parseVmpayApiKey(value) !== value) throw new Error("vmpay_key_invalid");
  return value;
}
