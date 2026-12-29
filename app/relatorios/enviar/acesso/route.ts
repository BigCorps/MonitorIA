import { randomBytes } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { cookieName, cookieOptions, currentHash, digest, lifetime, reply, sameOrigin } from "../session";

export const runtime = "nodejs";
const invalid = () => reply({ message: "Código inválido, vencido ou já utilizado. Peça um novo código." }, 401);

export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply({ message: "Origem inválida." }, 403);
  try {
    if (request.headers.get("content-type")?.split(";")[0] !== "text/plain" ||
        Number(request.headers.get("content-length")) > 24) return invalid();
    const code = await request.text();
    if (!/^[a-zA-Z0-9_-]{24}$/.test(code)) return invalid();
    const limit = await consumeRateLimit({
      scope: "pdv-report-redeem", subject: request.headers.get("x-real-ip") || "shared",
      limit: 12, windowSeconds: 60,
    });
    if (!limit.allowed) return reply({ message: "Aguarde um minuto antes de tentar de novo." }, 429);
    const now = new Date();
    const secret = randomBytes(32).toString("base64url");
    // One statement consumes the code. Concurrent requests cannot both win.
    const { data, error } = await createAdminClient().from("pdv_upload_grants").update({
      code_hash: null, session_hash: digest(secret), redeemed_at: now.toISOString(),
      expires_at: new Date(now.getTime() + lifetime * 1000).toISOString(),
    }).eq("code_hash", digest(code)).is("redeemed_at", null).is("revoked_at", null)
      .gt("expires_at", now.toISOString()).select("id").maybeSingle();
    if (error) throw Error("redeem_failed");
    if (!data) return invalid();
    const response = reply({ ok: true });
    response.cookies.set(cookieName, secret, { ...cookieOptions, maxAge: lifetime });
    return response;
  } catch {
    return reply({ message: "Não foi possível ativar o acesso agora. Atualize a página." }, 503);
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return reply({ message: "Origem inválida." }, 403);
  try {
    const hash = await currentHash();
    if (hash) {
      const { error } = await createAdminClient().from("pdv_upload_grants")
        .update({ session_hash: null, revoked_at: new Date().toISOString() })
        .eq("session_hash", hash).is("revoked_at", null);
      if (error) throw Error("revocation_failed");
    }
    const response = reply({ ok: true });
    response.cookies.set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    return response;
  } catch {
    return reply({ message: "Falha ao encerrar o acesso. Tente novamente." }, 503);
  }
}
