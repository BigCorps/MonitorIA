import { NextResponse } from "next/server";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { loadPdvSessionEvidence } from "@/src/pdv-legal/session-evidence";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { storedSaleForConference } from "@/src/pdv-legal/stored-sale";
import { consumeRateLimit,rateLimitHeaders } from "@/src/lib/rate-limit";
export const runtime="nodejs";
export const dynamic="force-dynamic";

/** Read-only, administrator-authorized local pilot export. No signed URLs or secrets. */
export async function GET(_request:Request,context:{params:Promise<{sessionId:string}>}){
  const unavailable=()=>NextResponse.json({error:"pilot_unavailable"},{status:404,headers:{"Cache-Control":"private, no-store"}});
  if(process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true")return unavailable();
  const scope=await getPdvPilotAdminScope();
  if(!scope)return unavailable();
  try {
    const limit=await consumeRateLimit({scope:"pdv-pilot-export",subject:scope.userId,limit:6,windowSeconds:60});
    if(!limit.allowed)return NextResponse.json({error:"too_many_requests"},{status:429,headers:{...rateLimitHeaders(limit),"Cache-Control":"private, no-store"}});
  }catch{return NextResponse.json({error:"pilot_unavailable"},{status:503,headers:{"Cache-Control":"private, no-store"}});}
  const {sessionId}=await context.params;
  const evidence=await loadPdvSessionEvidence(scope.organizationId,sessionId);
  if(!evidence||!evidence.endedAt||!evidence.clips.length||evidence.clips.length>12)return unavailable();
  const start=Date.parse(evidence.startedAt),end=Date.parse(evidence.endedAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>30*60_000)return unavailable();
  const from=new Date(start-20*60_000).toISOString(),to=new Date(end+20*60_000).toISOString();
  const admin=createAdminClient(),client=await createClient();
  const [sales,sessions]=await Promise.all([
    admin.from("pdv_legal_sale_records").select("sale_id,branch_code,terminal_id,opened_at,received_at,reversed_at,has_item_cancellation,is_reversed,has_payment_record,total_amount,cancelled_amount,registered_units,cancelled_units")
      .eq("organization_id",scope.organizationId).eq("branch_code",evidence.branchId).eq("terminal_id",evidence.terminalId)
      .or(`and(received_at.gte.${from},received_at.lte.${to}),and(received_at.is.null,opened_at.gte.${from},opened_at.lte.${to})`).limit(501),
    client.from("operational_sessions").select("id,started_at,ended_at").eq("organization_id",scope.organizationId)
      .eq("camera_id",evidence.cameraId).lte("started_at",to).or(`ended_at.gte.${from},ended_at.is.null`).limit(201),
  ]);
  if(sales.error||sessions.error||!sales.data||!sessions.data||sales.data.length>500||sessions.data.length>200)return unavailable();
  const items=sales.data.length?await admin.from("pdv_legal_sale_items")
    .select("sale_id,sale_reference,product_code,quantity,is_cancelled,moved_at,cancelled_at")
    .eq("organization_id",scope.organizationId).eq("branch_code",evidence.branchId).eq("terminal_id",evidence.terminalId)
    .in("sale_id",sales.data.map(s=>String(s.sale_id))).limit(12501):{data:[],error:null};
  if(items.error||!items.data||items.data.length>12500)return unavailable();
  let normalized;
  try {normalized=sales.data.map(s=>storedSaleForConference(s,items.data.filter(i=>i.sale_id===s.sale_id)));}
  catch{return unavailable();}
  const {coverage,clips,...ids}=evidence;
  const response=NextResponse.json({
    instructions:"Modelo local experimental. Confira autorização, direção da zona, início real dos vídeos, hashes e relógios antes de executar. Horários dos clipes abaixo são SOLICITADOS, não medidos. Reexporte após chegada de vendas/cancelamentos. Não equivale a homologação.",
    exportedAt:new Date().toISOString(),coverage,
    downloads:clips.map(c=>({assetId:c.assetId,href:`/api/storage-assets/${c.assetId}?download=1`,requestedStartedAt:c.startedAt,requestedEndedAt:c.endedAt})),
    manifest:{version:1,...ids,authorizationReference:"REQUIRES_WRITTEN_AUTHORIZATION",deadline:new Date(Date.now()+3600_000).toISOString(),
      clockOffsetSeconds:0,clockUncertaintyMs:86400_000,unitsComparable:false,sessionWindowComplete:false,
      direction:"left-to-right",sessions:sessions.data.map(s=>({id:String(s.id),startedAt:String(s.started_at),endedAt:String(s.ended_at??s.started_at)})),
      clips:clips.map(c=>({assetId:c.assetId,filePath:`/AUTHORIZED/${c.assetId}.mp4`,clipStartedAt:c.startedAt,sha256:c.sha256??"MISSING_SHA256"})),sales:normalized},
  },{headers:{"Cache-Control":"private, no-store","Content-Disposition":`attachment; filename="monitoria-pdv-${sessionId}.json"`}});
  return response;
}
