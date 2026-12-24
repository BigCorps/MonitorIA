import { NextResponse } from "next/server";
import type { createAdminClient } from "./supabase/admin";

// A legacy agent treats a 401 as revocation and a camera 403 as permanent.
// A failed lookup cannot establish either. Never grant access on a DB error.
export class AgentAuthUnavailable extends Error {
  constructor() { super("agent_auth_unavailable"); }
}

export function unavailableAgentResponse() {
  return NextResponse.json({ ok: false, error: "agent_auth_unavailable" }, {
    status: 503,
    headers: { "Cache-Control": "no-store", "Retry-After": "30" },
  });
}

export function agentAuthFailure(error: unknown) {
  if (!(error instanceof AgentAuthUnavailable)) throw error;
  return unavailableAgentResponse();
}

export async function authLookup<T extends { error: unknown }>(query: PromiseLike<T>): Promise<T> {
  let result: T;
  try { result = await query; }
  catch { throw new AgentAuthUnavailable(); }
  if (result.error) throw new AgentAuthUnavailable();
  return result;
}

// One claim per verification. The verifier rejects a failed callback, so retain
// the cause here, per request. Only a confirmed uniqueness conflict is a replay.
export function installationNonceClaim(db: ReturnType<typeof createAdminClient>) {
  let unavailable = false;
  return {
    get unavailable() { return unavailable; },
    async consume(agentId: string, nonce: string, timestampMs: number): Promise<boolean> {
      try {
        const { error } = await db.from("agent_installation_nonces").insert({
          agent_id: agentId, nonce, timestamp_ms: timestampMs,
        });
        if (!error) return true;
        unavailable = error.code !== "23505";
      } catch {
        unavailable = true;
      }
      return false;
    },
  };
}
