import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { TouchPaySummary } from "./contract";

type Location = { organizationId: string; siteId: string };
export type Binding = Location & { id: string; pointId: number; machineBoxId: number };
export type Preview = Binding & {
  revision: string | null;
  localName: string;
  summary: TouchPaySummary;
};

function secret(material: string | undefined, purpose: string) {
  const bytes = Buffer.from(material ?? "", "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== material)
    throw Error("touchpay_vault_unavailable");
  return Buffer.from(hkdfSync("sha256", bytes, "monitoria:touchpay:v1", purpose, 32));
}

export function touchPayVault(
  material = process.env.MONITORIA_TOUCHPAY_CREDENTIALS_KEY_B64,
  origin = process.env.TOUCHPAY_API_ORIGIN,
) {
  if (!origin) throw Error("touchpay_origin_missing");
  const encryption = secret(material, "credential");
  const signing = secret(material, "consent");
  const aad = (x: Binding) =>
    Buffer.from(
      JSON.stringify(["touchpay:v1", origin, x.organizationId, x.siteId, x.id, x.pointId, x.machineBoxId]),
    );
  const sign = (user: string, scope: Location, token: string, payload: string) =>
    createHmac("sha256", signing)
      .update(JSON.stringify([user, scope.organizationId, scope.siteId, origin, token, payload]))
      .digest();

  return {
    seal(binding: Binding, token: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", encryption, iv);
      cipher.setAAD(aad(binding));
      const bytes = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
      return [
        "v1",
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        bytes.toString("base64url"),
      ].join(".");
    },
    open(binding: Binding, envelope: string) {
      if (envelope.length > 5600 || !/^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/.test(envelope))
        throw Error("touchpay_invalid_envelope");
      const [iv, tag, bytes] = envelope
        .split(".")
        .slice(1)
        .map((x) => {
          const decoded = Buffer.from(x, "base64url");
          if (decoded.toString("base64url") !== x) throw Error("touchpay_invalid_envelope");
          return decoded;
        });
      const decipher = createDecipheriv("aes-256-gcm", encryption, iv);
      decipher.setAAD(aad(binding));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(bytes), decipher.final()]).toString("utf8");
    },
    // Only the signed, display-safe facts leave the server. The token is supplied
    // again by the existing password field when the administrator confirms.
    issue(user: string, preview: Preview, token: string, now = Date.now()) {
      const payload = Buffer.from(JSON.stringify({ preview, expires: now + 300_000 })).toString(
        "base64url",
      );
      return payload + "." + sign(user, preview, token, payload).toString("base64url");
    },
    verify(user: string, scope: Location, token: string, proof: unknown, now = Date.now()): Preview | null {
      if (typeof proof !== "string" || !/^[\w-]{1,4096}\.[\w-]{43}$/.test(proof)) return null;
      const [payload, signature] = proof.split(".");
      const expected = sign(user, scope, token, payload).toString("base64url");
      if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
      const { preview, expires } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return expires > now && expires <= now + 300_000 ? preview : null;
    },
  };
}
