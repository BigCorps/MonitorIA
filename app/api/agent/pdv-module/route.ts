import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { createHmac } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {localFiscalDetailsSchema,parseLocalFiscalDetails} from "@/src/pdv/local-fiscal-details";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});
const enabled = () => process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED === "true";
function hash(token: string) {
  const secret = process.env.MONITORIA_AGENT_SECRET;
  if (!secret || secret.length < 32) throw new Error("missing_secret");
  return createHmac("sha256", secret).update("pdv-module:" + token).digest("hex");
}
const id = (max: number) => z.string().min(1).max(max);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const instant = z.string().datetime({ offset: true }).nullable();
const decimal = (places: number) => z.string().regex(new RegExp("^[0-9]{1,11}\\.[0-9]{" + places + "}$"));
const Receipt = z.object({
  source: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  branchCode: id(30), terminalId: id(60), saleId: id(120),
  openedAt: instant, receivedAt: instant, reversedAt: instant,
  hasPaymentRecord: z.boolean(), isReversed: z.boolean(), hasItemCancellation: z.boolean(),
  registeredUnits: decimal(3), cancelledUnits: decimal(3), totalAmount: decimal(2).nullable(),
  fiscalDetails:localFiscalDetailsSchema.optional(),
}).strict().refine(r => (!r.hasPaymentRecord || !!r.receivedAt)&&(!r.fiscalDetails||!!parseLocalFiscalDetails(r.fiscalDetails,r)));
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enroll") }).strict(),
  z.object({ action: z.literal("ingest"), configRevision: revision, revision, receipt: Receipt }).strict(),
  z.object({ action: z.literal("control") }).strict(),
  z.object({ action: z.literal("ready"), configRevision: revision }).strict(),
]);

async function body(request: NextRequest) {
  // Keep enrollment body available for existing installation proof verification.
  const copy = request.clone();
  const reader = copy.body?.getReader();
  if (!reader) throw new Error("empty");
  let bytes = 0;
  const decoder = new TextDecoder();
  let value = "";
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      bytes += chunk.byteLength;
      if (bytes > 131072) throw new Error("oversize");
      value += decoder.decode(chunk, { stream: true });
    }
    return Body.parse(JSON.parse(value + decoder.decode()));
  } finally { void reader.cancel().catch(() => {}); }
}
export async function POST(request: NextRequest) {
  if (!enabled()) return response({ ok: false }, 404);
  try {
    let input: z.infer<typeof Body>;
    try { input = await body(request); } catch { return response({ ok: false, error: "invalid_request" }, 400); }
    const admin = createAdminClient();
    if (input.action === "enroll") {
      const agent = await authenticateAgent(request).catch(agentAuthFailure);
      if (agent instanceof Response) return agent;
      if (!agent?.installationProved || agent.androidMode || agent.platform !== "win32") return response({ ok: false }, 401);
      const {data:module,error:lookupError}=await admin.from("agent_pdv_modules").select("id")
        .eq("agent_id",agent.id).eq("organization_id",agent.organizationId).eq("site_id",agent.siteId).eq("enabled",true).maybeSingle();
      if(lookupError)return response({ok:false},503);
      if(!module)return response({ok:false},403);
      // Deterministic only within this provisioned module. A retry after a lost
      // response must deliver the same credential, not invalidate local state.
      const secret=process.env.MONITORIA_AGENT_SECRET;
      if(!secret||secret.length<32)throw new Error("missing_secret");
      const credential="mtp_"+createHmac("sha256",secret).update(JSON.stringify(["pdv-enroll-v1",module.id,agent.id,agent.organizationId,agent.siteId])).digest("base64url");
      const { data, error } = await admin.rpc("agent_pdv_enroll", {
        p_agent: agent.id, p_org: agent.organizationId, p_site: agent.siteId, p_hash: hash(credential),p_module:module.id,
      });
      if (error) return response({ ok: false }, 503);
      if (!data) return response({ ok: false }, 403);
      return response({ agentId:agent.id,scope: { connectorId: data, organizationId: agent.organizationId, siteId: agent.siteId }, credential });
    }
    const auth = request.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!/^mtp_[A-Za-z0-9_-]{43}$/.test(token)) return response({ ok: false }, 401);
    const tokenHash = hash(token);
    if (input.action === "ready") {
      const {data,error}=await admin.rpc("agent_pdv_ready",{p_hash:tokenHash,p_revision:input.configRevision});
      if(error)return response({ok:false},503);
      return data===true?response({ok:true}):response({ok:false},409);
    }
    if (input.action === "ingest") {
      const { data, error } = await admin.rpc("agent_pdv_ingest", {
        p_hash: tokenHash, p_config_revision: input.configRevision, p_revision: input.revision, p_receipt: input.receipt,
      });
      if (error) return response({ ok: false }, 503);
      if (data !== "accepted") return response({ ok: false, error: "receipt_not_accepted" }, 409);
      return response({ ok: true, saleId: input.receipt.saleId, revision: input.revision });
    }
    const { data: control, error } = await admin.rpc("agent_pdv_control", { p_hash: tokenHash });
    if (error) return response({ ok: false }, 503);
    if (!control) return response({ ok: false }, 403);
    return response(control);
  } catch { return response({ ok: false }, 503); }
}
