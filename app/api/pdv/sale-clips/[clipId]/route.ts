import {NextResponse} from "next/server";
import {z} from "zod";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {authorizeHistoricalOfficialClip} from "@/src/pdv-legal/official-zone-history";
import {authorizeLocalPdvClipForRead} from "@/src/pdv/local-receipt-clip-queue";
import {historicalClipDeadline,loadHistoricalEvidenceWindow,evidenceSignatureLifetime} from "@/src/lib/historical-evidence-window";
import {createAdminClient} from "@/src/lib/supabase/admin";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const gone=()=>new NextResponse(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
export async function GET(request:Request,{params}:{params:Promise<{clipId:string}>}){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true")return gone();
 const user=await getAuthenticatedUser();if(!user)return gone();
 const org=await getCurrentOrganization(user.id);if(!org)return gone();
 const {clipId}=await params;
 if(!z.string().uuid().safeParse(clipId).success)return gone();
 const admin=createAdminClient();
 try{
  const row=await admin.from("pdv_sale_clips")
    .select("id,organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,agent_id,local_module_id,part_index,status,requested_start_at,requested_end_at,ready_at,expires_at")
    .eq("id",clipId).eq("organization_id",org.id).eq("status","ready")
    .gt("expires_at",new Date().toISOString()).maybeSingle();
  if(row.error||!row.data)return gone();
  const clip=row.data;
  let deadline=Date.parse(clip.expires_at);
  // Also verify the receipt, authorized camera and active binding: a video
  // cannot leak after a camera moves to a different organization or terminal.
  if(clip.local_module_id){
   const localDeadline=await authorizeLocalPdvClipForRead(admin,org.id,{...clip,local_module_id:clip.local_module_id});
   if(localDeadline===null)return gone();
   deadline=localDeadline;
  }else{
  const [sale,binding,entitlement]=await Promise.all([
   admin.from("pdv_legal_sale_records").select("sale_id,received_at").eq("organization_id",org.id)
    .eq("branch_code",clip.branch_code).eq("terminal_id",clip.terminal_id).eq("sale_id",clip.sale_id).maybeSingle(),
   admin.from("pdv_legal_camera_bindings").select("camera_id").eq("organization_id",org.id)
    .eq("branch_code",clip.branch_code).eq("terminal_id",clip.terminal_id).eq("camera_id",clip.camera_id)
    .eq("zone_id",clip.zone_id).eq("status","draft").maybeSingle(),
   admin.from("camera_entitlements").select("monitoring_allowed,plan_code,clip_enabled,capture_ends_at")
    .eq("organization_id",org.id).eq("camera_id",clip.camera_id).maybeSingle(),
  ]);
  if(sale.error||binding.error||entitlement.error||!sale.data||!entitlement.data||
     (!binding.data&&!await authorizeHistoricalOfficialClip(admin,org.id,clip)))return gone();
  const rights=entitlement.data;
  if(rights.monitoring_allowed!==true||rights.plan_code!=="intensive"||rights.clip_enabled!==true||
     rights.capture_ends_at&&Date.parse(rights.capture_ends_at)<=Date.now()){
   if(rights.monitoring_allowed!==false)return gone();
   const w=await loadHistoricalEvidenceWindow(admin,org.id,clip.camera_id);
   const historical=historicalClipDeadline(w,clip,sale.data.received_at);
   if(historical===null)return gone();
   deadline=historical;
  }
  }
  // Same authorization as playback: download does not expose media or
  // redirect to a public bucket. The storage signer sets attachment headers.
  const wantsDownload=new URL(request.url).searchParams.get("download")==="1";
  const saleLabel=String(clip.sale_id).replace(/[^A-Za-z0-9_-]/g,"").slice(0,50)||clipId;
  const filename=`MonitorIA-venda-${saleLabel}-parte-${Number(clip.part_index)+1}.mp4`;
  const lifetime=evidenceSignatureLifetime(deadline,1800);
  if(lifetime===null)return gone();
  const signed=await admin.storage.from("pdv-sale-clips")
    .createSignedUrl(
      org.id+"/"+clip.camera_id+"/"+clipId+".mp4",
      lifetime,
      wantsDownload?{download:filename}:undefined,
    );
  if(signed.error||!signed.data?.signedUrl)return gone();
  const target=new URL(signed.data.signedUrl),base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
  if(target.protocol!=="https:"||target.origin!==base.origin||
    !target.pathname.startsWith("/storage/v1/object/sign/pdv-sale-clips/"))return gone();
  return new NextResponse(null,{status:307,headers:{
    Location:target.href,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
 }catch{return gone();}
}
