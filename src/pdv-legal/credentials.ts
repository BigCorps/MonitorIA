import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

type PdvCredentials = { code: string; apiToken: string; clientId: string };
function keyBytes(base64: string): Buffer {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 32 || raw.toString("base64") !== base64)
    throw new Error("pdv_secret_key_invalid");
  return raw;
}
export function encryptPdvCredentials(
  orgId: string, input: PdvCredentials, base64Key: string,
): string {
  if (!/^[0-9a-f-]{36}$/i.test(orgId) ||
      Object.values(input).some(x => !x.trim() || x.length > 400 || /[\r\n]/.test(x)))
    throw new Error("pdv_secret_input_invalid");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(base64Key), iv);
  cipher.setAAD(Buffer.from("monitoria:pdvlegal:v1:" + orgId));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(input), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(b => b.toString("base64url")).join(".");
}
/** Somente futuros workers autorizados devem chamar decrypt; nunca retornar à UI. */
export function decryptPdvCredentials(orgId: string, encoded: string, base64Key: string): PdvCredentials {
  const fields = encoded.split(".");
  if (fields.length !== 3) throw new Error("pdv_secret_ciphertext_invalid");
  const [iv, tag, ciphertext] = fields.map(s => Buffer.from(s, "base64url"));
  if (iv!.length !== 12 || tag!.length !== 16 || !ciphertext!.length)
    throw new Error("pdv_secret_ciphertext_invalid");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(base64Key), iv!);
  decipher.setAAD(Buffer.from("monitoria:pdvlegal:v1:" + orgId));
  decipher.setAuthTag(tag!);
  const value = JSON.parse(Buffer.concat([decipher.update(ciphertext!), decipher.final()]).toString("utf8")) as PdvCredentials;
  return value;
}
