#!/usr/bin/env node
// Never logs secret values, parser errors, key material or provider responses.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { pathToFileURL } from "node:url";

export function inspectV104Signing(env) {
  const required = ["ESIGNER_USERNAME", "ESIGNER_PASSWORD", "ESIGNER_CREDENTIAL_ID",
    "ESIGNER_TOTP_SECRET", "MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64",
    "MONITORIA_AGENT_RELEASE_KEY_SHA256"];
  const errors = required.filter((name) => !env[name]?.trim()).map((name) => `missing:${name}`);
  if (errors.length) return errors;
  if (!/^[a-f0-9]{64}$/.test(env.MONITORIA_AGENT_RELEASE_KEY_SHA256))
    return ["invalid:MONITORIA_AGENT_RELEASE_KEY_SHA256"];
  try {
    const encoded = env.MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64;
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
      return ["invalid:release_key_encoding"];
    const key = createPrivateKey(Buffer.from(encoded, "base64"));
    if (key.asymmetricKeyType !== "ed25519") return ["invalid:release_key_algorithm"];
    const pub = createPublicKey(key);
    const fingerprint = createHash("sha256").update(pub.export({ format: "der", type: "spki" })).digest("hex");
    if (fingerprint !== env.MONITORIA_AGENT_RELEASE_KEY_SHA256)
      return ["invalid:release_key_fingerprint_mismatch"];
    const challenge = Buffer.from("MonitorIA 1.0.4 signing preflight; not a release manifest");
    if (!verify(null, challenge, pub, sign(null, challenge, key)))
      return ["invalid:release_key_self_test"];
  } catch {
    return ["invalid:release_private_key"];
  }
  return [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = inspectV104Signing(process.env);
  if (errors.length) {
    console.error("Signing preflight blocked: " + errors.join(", "));
    process.exitCode = 1;
  } else {
    console.log("Ed25519 key, pinned fingerprint and local signature verified. eSigner credentials present; provider validity and Authenticode remain RC gates. No release published.");
  }
}
