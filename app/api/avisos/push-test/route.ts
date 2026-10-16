import { createVipPushTestHandlers } from "@/src/avisos/vip-push-test";
import { requirePushActor } from "@/src/avisos/push-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Restricted to one server-side allowlisted VIP binding, not a campaign route.
 * No caller-supplied message or recipient. All paid / worker gates stay OFF. */
const handlers = createVipPushTestHandlers({
  env: process.env,
  actor: requirePushActor,
  binding: async (actor, app, bindingId) => {
    const result = await createAdminClient().from("aviso_push_bindings")
      .select("id,origin,app_id,subscription_id,external_alias,user_id,organization_id")
      .eq("id",bindingId)
      .eq("user_id",actor.userId)
      .eq("organization_id",actor.organizationId)
      .eq("origin",app.origin)
      .eq("app_id",app.appId)
      .is("revoked_at",null)
      .gt("expires_at",new Date().toISOString())
      .maybeSingle();
    if(result.error) throw Error("test_binding_unavailable");
    return result.data;
  },
  claim: async subject => (await consumeRateLimit({
    scope:"monitoria-vip-single-test-push",
    subject,limit:1,windowSeconds:86400
  })).allowed,
});
export const GET = handlers.GET;
export const POST = handlers.POST;
