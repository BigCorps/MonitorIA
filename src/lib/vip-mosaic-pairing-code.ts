import { createHash, randomBytes } from "node:crypto";
import type { MosaicSetupCode } from "./vip-mosaic-onboarding-contract";

export async function createVipMosaicPairingCode(endsAt: string, persist: (
  hash: string, expiresAt: string,
) => PromiseLike<{ error: unknown }>): Promise<MosaicSetupCode> {
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Math.min(Date.now() + 15 * 60_000, Date.parse(endsAt))).toISOString();
  const { error } = await persist(createHash("sha256").update(code).digest("hex"), expiresAt);
  return error ? { message: "Não foi possível gerar o código." }
    : { code, expiresAt, message: "Cole este código de uso único no aplicativo em até 15 minutos." };
}
