import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const cookieName = "__Host-monitoria-report-upload";
export const cookieOptions = {
  path: "/", secure: true, httpOnly: true, sameSite: "lax" as const,
};
export const lifetime = 30 * 86400;
export const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export function sameOrigin(request: Request) {
  const url = new URL(request.url);
  return request.headers.get("origin") === url.origin &&
    (process.env.VERCEL_ENV !== "production" || url.origin === "https://monitoria.cam");
}
export const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function currentHash() {
  const token = (await cookies()).get(cookieName)?.value;
  return token && /^[a-zA-Z0-9_-]{43}$/.test(token) ? digest(token) : null;
}

// No Supabase session is issued to this browser. Re-check the issuer even for
// an unexpired grant, so an operator removed from the allowlist loses access.
export async function uploadSession() {
  const hash = await currentHash();
  if (!hash) return null;
  const admin = createAdminClient();
  const { data, error } = await admin.from("pdv_upload_grants")
    .select("actor_id,expires_at").eq("session_hash", hash)
    .is("revoked_at", null).not("redeemed_at", "is", null)
    .gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) throw Error("grant_unavailable");
  if (!data) return null;
  const issuer = await admin.auth.admin.getUserById(data.actor_id);
  if (issuer.error && issuer.error.status !== 404) throw Error("issuer_unavailable");
  const user = issuer.data?.user;
  if (!user || user.id !== data.actor_id || !user.email_confirmed_at ||
      (user.banned_until && Date.parse(user.banned_until) > Date.now()) ||
      !isInternalOperatorEmail(user.email)) return null;
  return { admin, hash, actor: user.id, expiresAt: data.expires_at as string };
}
