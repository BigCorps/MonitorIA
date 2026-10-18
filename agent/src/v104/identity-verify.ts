import {
  createHash,
  createPrivateKey,
  createPublicKey,
  timingSafeEqual,
} from "node:crypto";

/**
 * Agent v1.0.4: validate a decrypted private key against the public key and
 * stable key ID persisted for the same installation before enabling PoP.
 * A successful vault.open alone is NOT sufficient evidence of key integrity.
 */
export function validateLocalInstallationKey(
  privateKeyPem: string,
  expectedPublicKeyPem: string,
  expectedKeyId: string,
): void {
  try {
    const privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("invalid_algorithm");
    const derived = createPublicKey(privateKey).export({
      type: "spki",
      format: "der",
    }) as Buffer;
    const expectedPublic = createPublicKey(expectedPublicKeyPem);
    if (expectedPublic.asymmetricKeyType !== "ed25519") throw new Error("invalid_algorithm");
    const expected = expectedPublic.export({
      type: "spki",
      format: "der",
    }) as Buffer;
    const derivedKeyId = createHash("sha256").update(derived).digest("hex");
    if (
      derived.length !== expected.length ||
      !timingSafeEqual(derived, expected) ||
      derivedKeyId !== expectedKeyId
    ) {
      throw new Error("key_mismatch");
    }
  } catch {
    throw new Error("installation_private_key_binding_invalid");
  }
}
