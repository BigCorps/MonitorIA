import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/src/lib/supabase/server";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";

export function reply(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
export function failure(error: string, status: number) {
  return reply({ ok: false, error }, status);
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return (
    origin === new URL(request.url).origin &&
    request.headers.get("sec-fetch-site") !== "cross-site"
  );
}
export async function readBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T> {
  // Bound the actual stream, including chunked bodies. Do not log validation errors.
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_request");
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      throw new Error("invalid_request");
    }
    chunks.push(value);
  }
  return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}
export async function principal(operator = false, clientFactory = createClient) {
  const db = await clientFactory();
  // Server verified user, including current email, rather than user_metadata.
  const { data, error } = await db.auth.getUser();
  if (error || !data.user)
    return { response: failure("authentication_required", 401) } as const;
  // Evaluate the CURRENT database policy, including changes since JWT issuance.
  // Fail closed before any service-role query or operator queue is exposed.
  const mfa = await db.rpc("current_session_meets_mfa_policy");
  if (mfa.error) return { response: failure("authentication_policy_unavailable", 503) } as const;
  if (mfa.data !== true) return { response: failure("mfa_required", 403) } as const;
  if (
    operator &&
    (!data.user.email_confirmed_at || !isInternalOperatorEmail(data.user.email))
  ) {
    return { response: failure("not_authorized", 403) } as const;
  }
  return { db, user: data.user } as const;
}
export function rpcFailure(message: string) {
  if (message.includes("not_authorized")) return failure("not_authorized", 403);
  if (message.includes("request_not_found"))
    return failure("request_not_found", 404);
  for (const code of [
    "idempotency_conflict",
    "active_request_exists",
    "revision_conflict",
    "invalid_transition",
    "unsafe_binding",
    "site_not_found",
    "installation_not_empty",
    "fingerprint_conflict",
    "trial_already_started",
    "protocol_unsupported",
  ]) {
    if (message.includes(code)) return failure(code, 409);
  }
  return failure("assisted_service_unavailable", 503);
}
