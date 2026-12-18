import {
  createCipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  constants,
} from "node:crypto";

// JWE Compact Serialization (RFC 7516). No URL or Storage token in MCP content.
function key(spki: string) {
  const der = Buffer.from(spki, "base64");
  const k = createPublicKey({ key: der, type: "spki", format: "der" });
  if (
    k.asymmetricKeyType !== "rsa" ||
    (k.asymmetricKeyDetails?.modulusLength ?? 0) < 3072 ||
    k.export({ format: "der", type: "spki" }).toString("base64") !== spki
  )
    throw Error("delivery_key");
  return k;
}
export function validKey(spki: string) {
  try {
    key(spki);
    return true;
  } catch {
    return false;
  }
}
export function seal(
  spki: string,
  payload: {
    url: string;
    transfer_id: string;
    audit_id: string;
    file_id: string;
  },
) {
  const header = Buffer.from(
    JSON.stringify({ alg: "RSA-OAEP-256", enc: "A256GCM" }),
  ).toString("base64url");
  const cek = randomBytes(32),
    iv = randomBytes(12);
  const encrypted = publicEncrypt(
    {
      key: key(spki),
      oaepHash: "sha256",
      padding: constants.RSA_PKCS1_OAEP_PADDING,
    },
    cek,
  );
  const aes = createCipheriv("aes-256-gcm", cek, iv);
  aes.setAAD(Buffer.from(header, "ascii"));
  const data = Buffer.concat([
    aes.update(JSON.stringify(payload), "utf8"),
    aes.final(),
  ]);
  return [
    header,
    ...[encrypted, iv, data, aes.getAuthTag()].map((x) =>
      x.toString("base64url"),
    ),
  ].join(".");
}
