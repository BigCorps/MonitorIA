import { after, NextResponse, type NextRequest } from "next/server";
import { isolatedInferencePreview } from "@/src/inference-homolog/preview";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { claimHybrid, complementHybrid, hybridPublishSchema, publishHybrid, stationDigest } from "@/src/vision/inference-hybrid";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const limit = 256 * 1024;

function reply(body: unknown, status = 200) {
  return NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
}

export async function POST(request: NextRequest) {
  if (process.env.MONITORIA_INFERENCE_HYBRID_ENABLED!=="1") return reply({code:"disabled"},404);
  const digest = stationDigest(request.headers.get("authorization"));
  if (!digest) return reply({code:"unauthorized"},401);
  if (!request.headers.get("content-type")?.startsWith("application/json") || !request.body) {
    return reply({code:"content_type"},415);
  }
  const stream = request.body.getReader();
  const items: Uint8Array[] = [];
  let length = 0;
  let body: unknown;
  try {
    for (;;) {
      const item = await stream.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length>limit) {
        await stream.cancel();
        return reply({code:"body_size"},413);
      }
      items.push(item.value);
    }
    body=JSON.parse(Buffer.concat(items).toString("utf8"));
  } catch {
    return reply({code:"bad_json"},400);
  } finally {
    stream.releaseLock();
  }
  const admin=createAdminClient();
  try {
    const scoped = await admin.rpc("inference_hybrid_station_scope",{p_digest:digest});
    if (scoped.error) throw Error("hybrid_station_scope");
    if (!scoped.data || scoped.data!==process.env.MONITORIA_INFERENCE_HYBRID_ORGANIZATION_ID) {
      return reply({code:"unauthorized"},401);
    }
    if (body && typeof body==="object" && Object.keys(body).length===1 && (body as {action?:string}).action==="claim") {
      const claim=await claimHybrid(admin,digest);
      if (!claim) return reply({code:"unauthorized"},401);
      if (process.env.MONITORIA_INFERENCE_LUNA_ENABLED==="1" && !isolatedInferencePreview()) after(async () => {
        try {
          const {data,error}=await admin.rpc("inference_hybrid_recovery",{p_digest:digest});
          if (error || !data) return;
          const pending=hybridPublishSchema.safeParse(data);
          if (!pending.success) return;
          const publication=await publishHybrid(admin,digest,pending.data);
          if (publication) await complementHybrid(admin,digest,publication);
        } catch { console.error("inference_hybrid_review_recovery"); }
      });
      return reply(claim);
    }
    const input=hybridPublishSchema.safeParse(body);
    if (!input.success) return reply({code:"bad_revision"},400);
    const result=await publishHybrid(admin,digest,input.data);
    if (!result) return reply({code:"revision_rejected"},409);
    after(async () => {
      try { await complementHybrid(admin,digest,result); }
      catch { console.error("inference_hybrid_review_failed"); }
    });
    return reply(result.ack);
  } catch {
    return reply({code:"hybrid_unavailable"},503);
  }
}
