import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { CAMERA_ANALYSIS_PLANS } from "@/src/lib/analysis-plans";
import { createAdminClient } from "@/src/lib/supabase/admin";

const key = z.string().regex(/^B[A-Za-z0-9_-]{86}$/);
const bodySchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("preview"), id: z.string().uuid(), key, ready: z.boolean(),
    envelope: z.string().max(220000).regex(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/) }),
  z.object({ op: z.literal("reserve"), id: z.string().uuid() }),
  z.object({ op: z.literal("connected"), id: z.string().uuid() }),
  z.object({ op: z.literal("revoked"), id: z.string().uuid() }),
  z.object({ op: z.literal("network"), id: z.string().uuid(), changed: z.boolean() }),
  z.object({ op: z.literal("failed"), id: z.string().uuid(), reason: z.enum(["private_network", "firewall", "receiver", "restart", "binding"]) }),
]);

function response(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  const agent = await authenticateAgent(request).catch(agentAuthFailure);
  if (agent instanceof Response) return agent;
  if (!agent?.installationProved || agent.androidMode || agent.platform !== "win32" || !["1.0.8", "1.0.9"].includes(agent.version)) return response({ ok: false }, 401);
  const input = bodySchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return response({ ok: false }, 400);
  const body = input.data;
  const db = createAdminClient();
  const now = new Date().toISOString();
  if (body.op === "reserve") {
    const { data, error } = await db.rpc("reserve_rtmp_camera", {
      p_session: body.id, p_agent: agent.id, p_plan: CAMERA_ANALYSIS_PLANS.basic,
    });
    return data && !error ? response({ ok: true, cameraId: data }) : response({ ok: false }, 409);
  }

  const clear = { browser_key: null, agent_key: null, envelope: null };
  let change: Record<string, unknown>;
  let from: string[];
  switch (body.op) {
    case "preview":
      change = { state: body.ready ? "ready" : "waiting", agent_key: body.key, envelope: body.envelope };
      from = ["pending", "waiting", "ready"];
      break;
    case "connected":
      change = { ...clear, state: "connected", network_changed: false };
      from = ["confirm", "connected"];
      break;
    case "revoked":
      change = { ...clear, state: "revoked" };
      from = ["revoke", "revoked"];
      break;
    case "network":
      change = { network_changed: body.changed };
      from = ["connected"];
      break;
    case "failed":
      change = { ...clear, state: "failed", failure: body.reason };
      from = ["pending", "waiting", "ready", "confirm"];
      break;
  }
  let mutation = db.from("agent_rtmp_setups").update(change).eq("id", body.id).eq("agent_id", agent.id).in("state", from);
  if (body.op === "preview" || body.op === "failed" || body.op === "connected") mutation = mutation.gt("expires_at", now);
  if (body.op === "connected") mutation = mutation.not("camera_id", "is", null);
  const { data, error } = await mutation.select("camera_id").maybeSingle();
  if (!data || error) return response({ ok: false }, 409);
  if (body.op === "connected") {
    const previous = await db.from("agent_rtmp_setups").update({ ...clear, state: "superseded" })
      .eq("agent_id", agent.id).eq("camera_id", data.camera_id).eq("state", "connected").neq("id", body.id);
    if (previous.error) return response({ ok: false }, 503);
  }
  return response({ ok: true });
}
