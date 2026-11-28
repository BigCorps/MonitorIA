import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { androidConventionalEnabled, androidPilotEnabled, ANDROID_AGENT_VERSION } from "@/src/lib/android-agent-policy";
import { verifyAndroidPairProof } from "@/src/lib/android-agent-pair-proof";
import { hashAgentToken, hashPairingCode } from "@/src/lib/agent-security";
import { createAdminClient } from "@/src/lib/supabase/admin";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({ code: z.string().min(8).max(40), agentToken: z.string().max(100), publicKeyPem: z.string().min(80).max(1024), timestampMs: z.number().int(), nonce: z.string().max(86), signature: z.string().max(88), architecture: z.string().max(80) }).strict();
const reply = (body: object, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function POST(request: NextRequest) {
  const conventional = new URL(request.url).pathname === "/api/agent/android/conventional/pair";
  if (!(conventional ? androidConventionalEnabled() : androidPilotEnabled())) {
    return reply({ ok: false, error: conventional ? "android_pairing_paused" : "android_private_pilot_paused" }, 503);
  }
  try {
    // Bound raw stream before JSON allocation; do not trust Content-Length.
    const reader = request.body?.getReader(); if (!reader) return reply({ ok: false, error: "invalid_request" }, 400);
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 4096) { void reader.cancel(); return reply({ ok: false, error: "invalid_request" }, 413); } chunks.push(chunk.value); }
    const input = schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    const keyId = verifyAndroidPairProof(input);
    if (!keyId) return reply({ ok: false, error: "invalid_pair_proof" }, 401);
    const args = {
      p_code_hash: hashPairingCode(input.code), p_token_hash: hashAgentToken(input.agentToken),
      p_key_id: keyId, p_public_key_pem: input.publicKeyPem, p_architecture: input.architecture,
    };
    const db = createAdminClient();
    const { data, error } = conventional
      ? await db.rpc("pair_android_conventional_agent", args)
      : await db.rpc("pair_android_private_agent", { ...args, p_version: ANDROID_AGENT_VERSION });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return reply({ ok: false, error: "android_project_or_pairing_not_authorized" }, 403);
    return reply({ ok: true, agentId: String(row.agent_id) }, 200);
  } catch { return reply({ ok: false, error: "android_pairing_not_completed" }, 400); }
}
