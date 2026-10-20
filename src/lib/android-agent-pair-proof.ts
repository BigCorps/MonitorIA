import { createHash, createPublicKey, verify } from "node:crypto";
import { installationKeyId } from "./agent-installation-proof";
import { normalizePairingCode } from "./agent-security";
export type AndroidPairProof = { code: string; agentToken: string; publicKeyPem: string; timestampMs: number; nonce: string; signature: string };
export function verifyAndroidPairProof(input: AndroidPairProof, now = Date.now()): string | null {
  try {
    if (!Number.isSafeInteger(input.timestampMs) || Math.abs(now - input.timestampMs) > 90_000 ||
        !/^[A-Za-z0-9_-]{22,86}$/.test(input.nonce) || !/^[A-Za-z0-9_-]{86}$/.test(input.signature) ||
        !/^android_[A-Za-z0-9_-]{64}$/.test(input.agentToken)) return null;
    const keyId = installationKeyId(input.publicKeyPem);
    const hash = (v: string) => createHash("sha256").update(v).digest("hex");
    const message = Buffer.from(`MONITORIA-ANDROID-PAIR-V1\n${hash(normalizePairingCode(input.code))}\n${keyId}\n${hash(input.agentToken)}\n${input.timestampMs}\n${input.nonce}\n`);
    return verify(null, message, createPublicKey(input.publicKeyPem), Buffer.from(input.signature, "base64url")) ? keyId : null;
  } catch { return null; }
}
