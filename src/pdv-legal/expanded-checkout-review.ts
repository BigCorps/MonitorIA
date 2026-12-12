import type {SupabaseClient} from "@supabase/supabase-js";
import {createHash,randomUUID} from "node:crypto";
import sharp from "sharp";
import type {ExpandedCheckout} from "./expanded-checkout-policy";
import {hasCommittedWindow} from "./checkout-activity-policy";
import {readObject} from "./uploaded-clip-recovery";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractRecoveredVideoFrames} from "./recovered-video-frames";

type Clip={id:string;branch_code:string;terminal_id:string;content_sha256:string|null;byte_size:number|string|null;requested_start_at:string;requested_end_at:string;actual_duration_seconds:number|string|null};
export async function exclusiveCheckoutWindow(db:SupabaseClient,org:string,clip:Clip,area:ExpandedCheckout){
 const start=Date.parse(clip.requested_start_at),end=Date.parse(clip.requested_end_at);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>180000||!area.otherTerminals.length)return false;
 const from=new Date(start-15000).toISOString(),to=new Date(end+15000).toISOString();
 const [batches,other]=await Promise.all([
  db.from("pdv_legal_sync_batches").select("window_from,window_to").eq("organization_id",org).eq("branch_code",clip.branch_code).eq("state","committed").lt("window_from",to).gt("window_to",from).limit(101).abortSignal(AbortSignal.timeout(3000)),
  db.from("pdv_legal_sale_records").select("sale_id").eq("organization_id",org).eq("branch_code",clip.branch_code).in("terminal_id",area.otherTerminals)
    .gte("received_at",from).or(`opened_at.lte.${to},and(opened_at.is.null,received_at.lte.${new Date(end+180000).toISOString()})`).limit(1).abortSignal(AbortSignal.timeout(3000))
 ]);
 return !batches.error&&!other.error&&!!batches.data&&batches.data.length<=100&&other.data?.length===0&&hasCommittedWindow({from,to},batches.data);
}
export async function maskExpandedCheckout(bytes:Buffer,area:ExpandedCheckout){
 const image=sharp(bytes,{limitInputPixels:2000000,failOn:"warning"});const meta=await image.metadata();
 const w=meta.width??0,h=meta.height??0;
 if(!w||!h||w>1600||h>1200)throw Error("expanded_geometry");
 const left=Math.max(0,Math.floor(Math.min(...area.polygon.map(p=>p[0]!))*w));
 const top=Math.max(0,Math.floor(Math.min(...area.polygon.map(p=>p[1]!))*h));
 const right=Math.min(w,Math.ceil(Math.max(...area.polygon.map(p=>p[0]!))*w));
 const bottom=Math.min(h,Math.ceil(Math.max(...area.polygon.map(p=>p[1]!))*h));
 const width=right-left,height=bottom-top;if(width<20||height<20)throw Error("expanded_geometry");
 const points=(poly:number[][])=>poly.map(p=>[(p[0]!*w-left).toFixed(3),(p[1]!*h-top).toFixed(3)].join(",")).join(" ");
 // Mask to the shared checkout envelope, not the store or corridor. The
 // outline is an annotation of the primary register, not visual evidence.
 const svg=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${points(area.polygon)}" fill="white"/></svg>`);
 const outline=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><polygon points="${points(area.primary)}" fill="none" stroke="#00d8ff" stroke-width="1.2"/></svg>`);
 const cut=await image.extract({left,top,width,height}).ensureAlpha().toBuffer();
 const masked=await sharp(cut).composite([{input:svg,blend:"dest-in"}]).png().toBuffer();
 return sharp(masked).composite([{input:outline}]).flatten({background:"#202020"}).jpeg({quality:86}).toBuffer();
}
/** Only called for a scoped V4 review permit. No AI invocation here. */
export async function prepareExpandedCheckout(db:SupabaseClient,org:string,camera:string,clip:Clip,area:ExpandedCheckout){
 try{
  if(!await exclusiveCheckoutWindow(db,org,clip,area))return null;
  const requested=Date.parse(clip.requested_end_at)-Date.parse(clip.requested_start_at);
  const video=await readObject(db,"pdv-sale-clips",org+"/"+camera+"/"+clip.id+".mp4",100*1024*1024,"video/mp4");
  if(!video||video.length!==Number(clip.byte_size)||createHash("sha256").update(video).digest("hex")!==clip.content_sha256)return null;
  const verified=inspectPdvUploadedVideo(video,requested/1000);
  if(!verified||verified.contentSha256!==clip.content_sha256||Math.abs(verified.actualDurationSeconds-Number(clip.actual_duration_seconds))>1)return null;
  const samples=await extractRecoveredVideoFrames(video,verified.actualDurationSeconds,requested,12,undefined,[],false,true);
  const images:{evidenceId:string;dataUrl:string}[]=[],offsets:number[]=[];
  const hashes=new Set<string>();
  for(const sample of samples){
   const jpg=await maskExpandedCheckout(sample.bytes,area);
   const hash=createHash("sha256").update(jpg).digest("hex");if(hashes.has(hash))continue;hashes.add(hash);
   images.push({evidenceId:randomUUID(),dataUrl:"data:image/jpeg;base64,"+jpg.toString("base64")});
   offsets.push(sample.offsetMs);
  }
  if(images.length<2||images.length>12)return null;
  return {images,offsets};
 }catch{return null;}
}
