import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {decideSharedCounter} from "./shared-counter-policy";
import {historicalSharedPdvConfigs} from "./shared-counter-settings";
import type {PdvTemporalSequence} from "./temporal-sequence";
import {pdvDisplayAspect,type PdvMediaGeometry} from "./media-geometry";
import {selectAttendedBounds,attendedContextPolygon} from "./attended-context";

const point=z.object({x:z.number().finite().min(0).max(1),y:z.number().finite().min(0).max(1)}).strict();
export const temporalZoneContextSchema=z.object({version:z.literal(1),profileId:z.string().uuid(),zoneId:z.string().uuid(),polygonHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type TemporalZoneContext=z.infer<typeof temporalZoneContextSchema>;
export type TemporalZone=Readonly<{context:TemporalZoneContext;polygon:readonly z.infer<typeof point>[];additionalPolygons?:readonly (readonly z.infer<typeof point>[])[];attendedPolygon?:readonly z.infer<typeof point>[];deferUntil?:number} >;
export function parseTemporalZone(profileId:string,zoneId:string,raw:unknown):TemporalZone{
 z.string().uuid().parse(profileId);z.string().uuid().parse(zoneId);
 const polygon=z.array(point).min(3).max(24).parse(raw);
 if(new Set(polygon.map(p=>`${p.x},${p.y}`)).size!==polygon.length)throw new Error("pdv_temporal_zone_invalid");
 let area=0;
 for(let i=0;i<polygon.length;i++){const a=polygon[i]!,b=polygon[(i+1)%polygon.length]!;area+=a.x*b.y-b.x*a.y;}
 if(Math.abs(area)<0.0002)throw new Error("pdv_temporal_zone_invalid");
 // Nonadjacent crossing or touching edges are invalid. No ambiguous fill rules.
 const cross=(a:typeof polygon[number],b:typeof a,c:typeof a)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
 const touches=(a:typeof polygon[number],b:typeof a,c:typeof a)=>Math.abs(cross(a,b,c))<1e-12&&c.x>=Math.min(a.x,b.x)&&c.x<=Math.max(a.x,b.x)&&c.y>=Math.min(a.y,b.y)&&c.y<=Math.max(a.y,b.y);
 for(let i=0;i<polygon.length;i++)for(let j=i+1;j<polygon.length;j++){
  if(j===i+1||(i===0&&j===polygon.length-1))continue;
  const a=polygon[i]!,b=polygon[(i+1)%polygon.length]!,c=polygon[j]!,d=polygon[(j+1)%polygon.length]!;
  if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0||touches(a,b,c)||touches(a,b,d)||touches(c,d,a)||touches(c,d,b))throw new Error("pdv_temporal_zone_invalid");
 }
 const polygonHash=createHash("sha256").update(JSON.stringify({profileId,zoneId,polygon:polygon.map(p=>[p.x,p.y])})).digest("hex");
 return {context:{version:1,profileId,zoneId,polygonHash},polygon};
}
/** Union of the two exact surfaces, not a bounding rectangle: the divider,
 * terminals and all other masked pixels remain excluded. */
export function combineTemporalZones(primary:TemporalZone,peer:TemporalZone):TemporalZone{
 if(primary.context.profileId!==peer.context.profileId||primary.context.zoneId===peer.context.zoneId)throw new Error("pdv_shared_zone_invalid");
 const a=parseTemporalZone(primary.context.profileId,primary.context.zoneId,primary.polygon);
 const b=parseTemporalZone(peer.context.profileId,peer.context.zoneId,peer.polygon);
 const additionalPolygons=[b.polygon];
 return {context:{...a.context,polygonHash:sharedPolygonHash(a,additionalPolygons)},polygon:a.polygon,additionalPolygons};
}
function sharedPolygonHash(primary:TemporalZone,additional:readonly (readonly z.infer<typeof point>[])[]){
 return createHash("sha256").update(JSON.stringify({primary:primary.context.polygonHash,additional:additional.map(p=>p.map(v=>[v.x,v.y]))})).digest("hex");
}
export function withAttendedContext(primary:TemporalZone,polygon:readonly z.infer<typeof point>[]):TemporalZone{
 if(primary.additionalPolygons?.length||primary.attendedPolygon)throw Error("pdv_attended_zone_invalid");
 const a=parseTemporalZone(primary.context.profileId,primary.context.zoneId,primary.polygon);
 const b=parseTemporalZone(primary.context.profileId,primary.context.zoneId,polygon);
 const bounds={left:Math.min(...b.polygon.map(v=>v.x)),top:Math.min(...b.polygon.map(v=>v.y)),right:Math.max(...b.polygon.map(v=>v.x)),bottom:Math.max(...b.polygon.map(v=>v.y))};
 const canonical=attendedContextPolygon(bounds,a.polygon,[]);
 if(!canonical||JSON.stringify(canonical)!==JSON.stringify(b.polygon))throw Error("pdv_attended_zone_invalid");
 const polygonHash=createHash("sha256").update(JSON.stringify({primary:a.context.polygonHash,attendedV1:b.context.polygonHash})).digest("hex");
 return {...a,context:{...a.context,polygonHash},attendedPolygon:b.polygon};
}
export function sameTemporalZone(a:unknown,b:unknown):boolean{
 const left=temporalZoneContextSchema.safeParse(a),right=temporalZoneContextSchema.safeParse(b);
 return left.success&&right.success&&left.data.profileId===right.data.profileId&&left.data.zoneId===right.data.zoneId&&left.data.polygonHash===right.data.polygonHash;
}
/** A local receipt clip freezes its profile zone at issuance. Other
 * integrations keep their existing active-profile policy. Never trust a
 * polygon, profile or context hash from Agent/browser requests. */
export async function resolveTemporalZone(admin:Pick<SupabaseClient,"from">&Partial<Pick<SupabaseClient,"rpc">>,sequence:PdvTemporalSequence,options:{analysis?:boolean;expectedContext?:unknown}={}):Promise<TemporalZone|null>{
 const signal=AbortSignal.timeout(5000);
 try{
  let physicalZoneId=sequence.zoneId,frozenLocal=false;
  if(sequence.version===2&&sequence.localReceipt){
   const clip=await admin.from("pdv_sale_clips").select("analysis_zone_id,status,expires_at,requested_start_at,requested_end_at")
    .eq("id",sequence.sessionId).eq("organization_id",sequence.organizationId).eq("camera_id",sequence.cameraId)
    .eq("local_module_id",sequence.localReceipt.moduleId).eq("sale_id",sequence.localReceipt.saleId)
    .eq("branch_code",sequence.branchId).eq("terminal_id",sequence.terminalId).eq("zone_id",sequence.zoneId)
    .abortSignal(signal).maybeSingle();
   // Deployment compatibility: before the schema migration, retain the
   // exact former active-profile requirement. No fallback for other errors.
   const oldSchema=clip.error&&["42703","PGRST204"].includes(clip.error.code)&&String(clip.error.message).includes("analysis_zone_id");
   if(!oldSchema){
    if(clip.error||!clip.data||!["claimed","ready"].includes(clip.data.status)
      ||!(Date.parse(clip.data.expires_at)>Date.now())
      ||Date.parse(clip.data.requested_start_at)!==Date.parse(sequence.startedAt)
      ||Date.parse(clip.data.requested_end_at)!==Date.parse(sequence.endedAt)
      ||!z.string().uuid().safeParse(clip.data.analysis_zone_id).success)return null;
    physicalZoneId=clip.data.analysis_zone_id;
    frozenLocal=true;
   }
  }
  let zoneQuery=admin.from("camera_zones").select("camera_profile_id,polygon").eq("organization_id",sequence.organizationId).eq("id",physicalZoneId);
  if(frozenLocal)zoneQuery=zoneQuery.eq("zone_type","service");
  const zone=await zoneQuery.abortSignal(signal).maybeSingle();
  if(zone.error||!zone.data)return null;
  let profileQuery=admin.from("camera_profiles").select("id,profile_metadata").eq("organization_id",sequence.organizationId).eq("camera_id",sequence.cameraId).eq("id",zone.data.camera_profile_id);
  if(!frozenLocal)profileQuery=profileQuery.eq("is_active",true);
  const profile=await profileQuery.abortSignal(signal).maybeSingle();
  if(profile.error||!profile.data)return null;
  // Keep the stable terminal zone ID in the signed visual context. The
  // profile ID and polygon hash identify the immutable physical version.
  const primary=parseTemporalZone(String(profile.data.id),sequence.zoneId,zone.data.polygon);
  if(frozenLocal){
   // Original completed observations retain the original proof. Never expand a
   // historical observation or let a configuration change invalidate its links.
   if(options.expectedContext&&sameTemporalZone(options.expectedContext,primary.context))return primary;
   // The profile editor is client-admin writable. Only service-owned billing
   // metadata can authorize a wider AI context, bound to the frozen profile.
   const settings=await admin.from("billing_accounts").select("metadata").eq("organization_id",sequence.organizationId).abortSignal(signal).maybeSingle();
   const bounds=settings.error?null:selectAttendedBounds(settings.data?.metadata,{...sequence,profileId:primary.context.profileId});
   if(bounds){
    const rows=await admin.from("camera_zones").select("id,polygon").eq("organization_id",sequence.organizationId)
      .eq("camera_profile_id",primary.context.profileId).eq("zone_type","service").limit(25).abortSignal(signal);
    if(!rows.error&&rows.data&&rows.data.length>0&&rows.data.length<25&&rows.data.some(v=>v.id===physicalZoneId)){
     const peers=rows.data.filter(v=>v.id!==physicalZoneId).map(v=>parseTemporalZone(primary.context.profileId,String(v.id),v.polygon).polygon);
     const polygon=attendedContextPolygon(bounds,primary.polygon,peers);
     if(polygon){
      const expanded=withAttendedContext(primary,polygon);
      if(!options.expectedContext||sameTemporalZone(options.expectedContext,expanded.context))return expanded;
     }
    }
   }
   return options.expectedContext?null:primary;
  }
  if(options.expectedContext&&sameTemporalZone(options.expectedContext,primary.context))return primary;
  if((!options.analysis&&!options.expectedContext)||!admin.rpc)return primary;
  const metadata=profile.data.profile_metadata;
  const historical=options.expectedContext?historicalSharedPdvConfigs(metadata?.sharedPdvReviewHistory,sequence.startedAt):[];
  // Historical configuration is never used to start a new analysis.
  const config=historical.length===1?historical[0]:metadata?.sharedPdvReview;
  if(!config)return primary;
  const decision=await decideSharedCounter(admin as Pick<SupabaseClient,"from"|"rpc">,sequence,String(profile.data.id),config);
  if(decision.kind==="defer")return options.analysis?{...primary,deferUntil:decision.until}:primary;
  if(decision.kind!=="shared")return primary;
  const peer=await admin.from("camera_zones").select("polygon").eq("organization_id",sequence.organizationId).eq("camera_profile_id",profile.data.id).eq("id",decision.peerZoneId).eq("zone_type","service").abortSignal(signal).maybeSingle();
  if(peer.error||!peer.data)return primary;
  const shared=combineTemporalZones(primary,parseTemporalZone(String(profile.data.id),decision.peerZoneId,peer.data.polygon));
  return options.expectedContext&&!sameTemporalZone(options.expectedContext,shared.context)?primary:shared;
 }catch{return null;}
}
/** Lossless mask after resizing: pixels outside the polygon are exactly black.
 * Bounded decoded pixels, output dimensions/bytes and iterations. No SVG/URL. */
export async function maskTemporalZoneImage(bytes:Buffer,zone:TemporalZone,signal?:AbortSignal,maxOutputBytes=262144,cropToZone=false,focusNative=false,geometry?:PdvMediaGeometry,useAttendedContext=false):Promise<Buffer>{
 const validated=parseTemporalZone(zone.context.profileId,zone.context.zoneId,zone.polygon);
 const additional=zone.additionalPolygons??[];
 if(additional.length>1)throw new Error("pdv_shared_zone_invalid");
 const basePolygons=[validated.polygon,...additional.map(p=>parseTemporalZone(zone.context.profileId,zone.context.zoneId,p).polygon)];
 if(zone.attendedPolygon&&additional.length)throw Error("pdv_attended_zone_invalid");
 const expanded=zone.attendedPolygon?withAttendedContext(validated,zone.attendedPolygon):undefined;
 const context=expanded?.context??(additional.length?{...validated.context,polygonHash:sharedPolygonHash(validated,basePolygons.slice(1))}:validated.context);
 const polygons=useAttendedContext&&expanded?.attendedPolygon?[expanded.attendedPolygon]:basePolygons;
 if(!sameTemporalZone(context,zone.context)||bytes.length<8||bytes.length>262144||signal?.aborted||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1024||maxOutputBytes>262144)throw new Error("pdv_temporal_zone_invalid");
 const {default:sharp}=await import("sharp");
 // Only the configured continuous-passage route opts in. Native decoding is
 // still bounded by the same pixel cap; mask BEFORE magnification.
 const focus=focusNative&&cropToZone;
 for(const width of focus?[0,1024,768,512,384,256,128,64]:[1024,768,512,384,256,128,64]){
  if(signal?.aborted)throw new Error("pdv_temporal_zone_deadline");
  let source=sharp(bytes,{limitInputPixels:4194304,failOn:"warning"}).rotate();
  if(width>0)source=source.resize({width,height:width,fit:"inside",withoutEnlargement:true});
  const decoded=await source.removeAlpha().toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  const {width:w,height:h,channels}=decoded.info;if(channels!==3||w<2||h<2)throw new Error("pdv_temporal_image_invalid");
  const masked=Buffer.alloc(w*h*3);
  for(let y=0;y<h;y++){
   const yy=(y+0.5)/h;
   for(const polygon of polygons){
   const xs:number[]=[];
   for(let i=0;i<polygon.length;i++){
    const a=polygon[i]!,b=polygon[(i+1)%polygon.length]!;
    if((a.y<=yy&&b.y>yy)||(b.y<=yy&&a.y>yy))xs.push(a.x+(yy-a.y)*(b.x-a.x)/(b.y-a.y));
   }
   xs.sort((a,b)=>a-b);
   for(let i=0;i+1<xs.length;i+=2){const start=Math.max(0,Math.ceil(xs[i]!*w-0.5)),end=Math.min(w,Math.ceil(xs[i+1]!*w-0.5));if(end>start)decoded.data.copy(masked,(y*w+start)*3,(y*w+start)*3,(y*w+end)*3);}
   }
  }
  // Crop only AFTER masking. A distant counter then fills the vision input,
  // without revealing a single pixel from the other register or outside zone.
  // Existing callers keep the original full-frame geometry by default.
  let output=sharp(masked,{raw:{width:w,height:h,channels:3}});
  if(cropToZone){
   const points=polygons.flat();
   const left=Math.max(0,Math.floor(Math.min(...points.map(p=>p.x))*w));
   const top=Math.max(0,Math.floor(Math.min(...points.map(p=>p.y))*h));
   const right=Math.min(w,Math.ceil(Math.max(...points.map(p=>p.x))*w));
   const bottom=Math.min(h,Math.ceil(Math.max(...points.map(p=>p.y))*h));
   if(right-left<2||bottom-top<2)throw new Error("pdv_temporal_zone_crop_invalid");
   output=output.extract({left,top,width:right-left,height:bottom-top});
   const display=pdvDisplayAspect(geometry,w,h);
   if(display){
    // Correct only the already masked crop. Normalized zone coordinates and
    // immutable source JPEGs remain untouched; nearest prevents mask bleed.
    const cropWidth=right-left,cropHeight=bottom-top;
    const desiredWidth=cropWidth*display/(w/h);
    const scale=Math.min(1,640/Math.max(desiredWidth,cropHeight));
    const cropped=await output.png({compressionLevel:6}).toBuffer();
    const corrected=await sharp(cropped,{limitInputPixels:4194304,failOn:"warning"})
      .resize({width:Math.max(2,Math.round(desiredWidth*scale)),height:Math.max(2,Math.round(cropHeight*scale)),fit:"fill",kernel:"nearest"})
      .png({compressionLevel:6}).toBuffer();
    if(signal?.aborted)throw new Error("pdv_temporal_zone_deadline");
    if(corrected.length<=maxOutputBytes)return corrected;
    // Expanded rectangular context contains more visual information. Try an
    // indexed PNG of the ALREADY masked image before discarding spatial detail.
    // The original crop, privacy mask and ordinary/second count stay untouched.
    if(useAttendedContext&&expanded){
     const indexed=await sharp(corrected,{limitInputPixels:4194304,failOn:"warning"})
      .png({palette:true,colours:256,dither:0,effort:3,compressionLevel:6}).toBuffer();
     if(signal?.aborted)throw new Error("pdv_temporal_zone_deadline");
     if(indexed.length<=maxOutputBytes)return indexed;
    }
    continue;
   }
   if(focus&&width===0){
    // Materialize the masked native crop first. Sharp may reorder resize and
    // extract in one pipeline, so magnify only this private, already masked ROI.
    const cropped=await output.png({compressionLevel:6}).toBuffer();
    const longest=Math.max(right-left,bottom-top);
    // Integer nearest-neighbor zoom preserves the source pixels and black
    // mask. It creates no new detail. Keep the native crop as a fallback.
    const factor=Math.max(1,Math.min(4,Math.floor(640/longest)));
    for(let zoom=factor;zoom>1;zoom--){
     if(signal?.aborted)throw new Error("pdv_temporal_zone_deadline");
     const enlarged=await sharp(cropped,{limitInputPixels:4194304,failOn:"warning"})
       .resize({width:(right-left)*zoom,height:(bottom-top)*zoom,fit:"fill",kernel:"nearest"})
       .png({compressionLevel:6}).toBuffer();
     if(enlarged.length<=maxOutputBytes)return enlarged;
    }
    if(cropped.length<=maxOutputBytes)return cropped;
    continue;
   }
  }
  const result=await output.png({compressionLevel:9}).toBuffer();
  if(result.length<=maxOutputBytes)return result;
 }
 throw new Error("pdv_temporal_mask_limit");
}
