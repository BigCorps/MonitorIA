import {correctedCameraImage} from "@/src/lib/camera-image-response";
import {loadPdvMediaGeometry} from "@/src/pdv-legal/continuous-counting-profile";
import {temporalEvidenceTtl} from "@/src/pdv-legal/temporal-evidence-ttl";
import {NextResponse} from "next/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {authorizeTemporalIngestion,PDV_TEMPORAL_BUCKET} from "@/src/pdv-legal/temporal-ingestion";
import {pdvTemporalSequenceSchema} from "@/src/pdv-legal/temporal-sequence";
import {resolveTemporalZone,sameTemporalZone} from "@/src/pdv-legal/temporal-zone";
export const dynamic="force-dynamic";
export async function GET(request:Request,context:{params:Promise<{sessionId:string;evidenceId:string}>}){
 const unavailable=()=>new NextResponse(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true")return unavailable();
 const user=await getAuthenticatedUser();if(!user)return unavailable();
 const org=await getCurrentOrganization(user.id);if(!org)return unavailable();
 const scope={organizationId:org.id};
 const {sessionId,evidenceId}=await context.params;
 if(![sessionId,evidenceId].every(id=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)))return unavailable();
 try{
  const admin=createAdminClient(),signal=AbortSignal.timeout(5000);
  const [row,gate]=await Promise.all([
   admin.from("pdv_temporal_sessions").select("sequence,frames,visual,expires_at").eq("organization_id",scope.organizationId).eq("session_id",sessionId).gt("expires_at",new Date().toISOString()).abortSignal(signal).maybeSingle(),
   admin.from("pdv_temporal_gates").select("enabled").eq("organization_id",scope.organizationId).abortSignal(signal).maybeSingle(),
  ]);
  if(row.error||gate.error||gate.data?.enabled!==true||!row.data)return unavailable();
  const seq=pdvTemporalSequenceSchema.safeParse(row.data.sequence);
  if(!seq.success||seq.data.organizationId!==scope.organizationId||seq.data.sessionId!==sessionId||!seq.data.frames.some(f=>f.evidenceId===evidenceId)||!await authorizeTemporalIngestion(admin,seq.data))return unavailable();
  // A completed observation/evidence link cannot survive an edited zone/profile.
  const zone=await resolveTemporalZone(admin,seq.data,{expectedContext:row.data.visual?.zoneContext});
  if(!zone||(row.data.visual&&!sameTemporalZone(row.data.visual.zoneContext,zone.context)))return unavailable();
  const frames=row.data.frames;if(!Array.isArray(frames))return unavailable();
  const f=frames.find(v=>v?.evidenceId===evidenceId);
  if(!f||typeof f.sha256!=="string"||!/^[a-f0-9]{64}$/.test(f.sha256)||f.storagePath!==`${scope.organizationId}/${sessionId}/${evidenceId}/${f.sha256}.jpg`)return unavailable();
  const ttl=temporalEvidenceTtl(row.data.expires_at);if(ttl<1)return unavailable();
  if(seq.data.localReceipt&&new URL(request.url).searchParams.get("original")!=="1"){
   const geometry=await loadPdvMediaGeometry(admin,seq.data);
   const corrected=await correctedCameraImage(admin,request,{bucket:PDV_TEMPORAL_BUCKET,path:f.storagePath,geometry,id:evidenceId,maxBytes:262144,sha256:f.sha256});
   if(corrected&&temporalEvidenceTtl(row.data.expires_at)>0)return corrected;
   if(corrected)return unavailable();
  }
  const signed=await admin.storage.from(PDV_TEMPORAL_BUCKET).createSignedUrl(f.storagePath,ttl);if(signed.error||!signed.data)return unavailable();
  if(temporalEvidenceTtl(row.data.expires_at)<ttl)return unavailable();
  const target=new URL(signed.data.signedUrl),base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
  if(target.protocol!=="https:"||target.origin!==base.origin||!target.pathname.startsWith(`/storage/v1/object/sign/${PDV_TEMPORAL_BUCKET}/`))return unavailable();
  return new NextResponse(null,{status:302,headers:{Location:target.href,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
 }catch{return unavailable();}
}
