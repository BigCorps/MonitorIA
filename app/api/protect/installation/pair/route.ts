import { isIP } from "node:net";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import {
  newProtectInstallationToken, protectCredentialHash, protectInstallationEnabled, protectPairingCodePattern,
} from "@/src/protect/installation";

export const runtime = "nodejs";
const reply = (data: object, status: number) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (!protectInstallationEnabled()) return reply({ error: "not_found" }, 404);
  const length = Number(request.headers.get("content-length"));
  if (!request.body || !Number.isInteger(length) || length < 1 || length > 128) return reply({ error: "invalid_request" }, 400);
  const reader = request.body.getReader();
  const buffer = new Uint8Array(length);
  let bytes = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("pairing_body_deadline")), 3000);
  });
  try {
    while (true) {
      const item = await Promise.race([reader.read(), deadline]);
      if (item.done) break;
      if (item.value.byteLength > length - bytes) throw new Error("pairing_body_length");
      buffer.set(item.value, bytes);
      bytes += item.value.byteLength;
    }
  } catch {
    void reader.cancel().catch(() => {});
    return reply({ error: "invalid_request" }, 400);
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }

  if (bytes !== length) return reply({ error: "invalid_request" }, 400);
  let input;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)); }
  catch { return reply({ error: "invalid_request" }, 400); }
  const code: unknown = input?.code;
  const expectedSite: unknown = input?.expected_site;
  if (expectedSite !== undefined &&
      (typeof expectedSite !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(expectedSite))) {
    return reply({ error: "invalid_request" }, 400);
  }
  if (typeof code !== "string" || !protectPairingCodePattern.test(code)) return reply({ error: "invalid_request" }, 400);

  try {
    const environment = process.env.VERCEL_ENV === "production" ? "production" : "preview";
    const forwarded = request.headers.get("x-vercel-forwarded-for")?.trim() ?? "";
    if (environment === "production" && isIP(forwarded)) {
      const origin = await consumeRateLimit({
        scope: "protect-commercial-pairing-origin",
        subject: protectCredentialHash("pair", forwarded), limit: 20, windowSeconds: 60,
      });
      if (!origin.allowed) return reply({ error: "too_many_attempts" }, 429);
    }
    const limit = await consumeRateLimit({ scope: "protect-commercial-pairing-exchange", subject: environment, limit: 300, windowSeconds: 60 });
    if (!limit.allowed) return reply({ error: "too_many_attempts" }, 429);
    const token = newProtectInstallationToken();
    const { data, error } = await createAdminClient().rpc("protect_exchange_pairing_code", {
      p_hash: protectCredentialHash("pair", code),
      p_token_hash: protectCredentialHash("installation", token),
      p_expected_site: expectedSite ?? null,
    });
    if (error) return reply({ error: "pairing_unavailable" }, 503);
    if (!data) return reply({ error: "invalid_or_expired_code" }, 404);
    return reply({ installation_id: data, token }, 200);
  } catch {
    return reply({ error: "pairing_unavailable" }, 503);
  }
}
