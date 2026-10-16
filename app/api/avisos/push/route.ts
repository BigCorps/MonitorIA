import { createPushHandlers } from "@/src/avisos/push-server";
import { requirePushActor } from "@/src/avisos/push-auth";
import { consumeRateLimit } from "@/src/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
import { pushStore } from "@/src/avisos/push-store";

const handlers = createPushHandlers({
  actor: requirePushActor,
  store: pushStore,
  env: process.env,
  limit: async actor => (await consumeRateLimit({
    scope: "avisos-push-configuration", subject: actor.organizationId + ":" + actor.userId,
    limit: 12, windowSeconds: 60,
  })).allowed,
});
export const GET = handlers.GET;
export const POST = handlers.POST;
export const DELETE = handlers.DELETE;
