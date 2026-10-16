import { createAdminClient } from "../lib/supabase/admin";
import type { PushStore } from "./push-server";

/** RPC responses arrive only after PostgREST commits its transaction. Never synthesize a receipt. */
export const pushStore: PushStore = {
  async call(action, input) {
    const result = await createAdminClient().rpc("aviso_push_device", {
      p_action: action, p_session: input.sessionId ?? input.actor?.sessionId ?? null, p_origin: input.origin, p_device: input.deviceId,
      p_user: input.actor?.userId ?? null, p_org: input.actor?.organizationId ?? null,
      p_alias: input.externalId ?? null, p_generation: input.generation ?? null,
      p_subscription: input.subscriptionId ?? null,
    });
    if (result.error) {
      // A low-cardinality diagnostic only: no user, org, device, token or SQL text.
      console.warn("avisos_push_rpc_unavailable", { action, code: result.error.code });
      throw Error("push_persistence_unavailable");
    }
    return result.data as { generation?: number; expiresAt?: string; persisted?: boolean; revoked?: boolean; enrollmentEnabled?: boolean } | null;
  },
};
