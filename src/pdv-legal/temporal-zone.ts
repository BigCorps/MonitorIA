import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import type {PdvTemporalSequence} from "./temporal-sequence";

const point=z.object({x:z.number().finite().min(0).max(1),y:z.number().finite().min(0).max(1)}).strict();
export const temporalZoneContextSchema=z.object({version:z.literal(1),profileId:z.string().uuid(),zoneId:z.string().uuid(),polygonHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type TemporalZoneContext=z.infer<typeof temporalZoneContextSchema>;
export type TemporalZone=Readonly<{context:TemporalZoneContext;polygon:readonly z.infer<typeof point>[]} >;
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
export function sameTemporalZone(a:unknown,b:unknown):boolean{
 const left=temporalZoneContextSchema.safeParse(a),right=temporalZoneContextSchema.safeParse(b);
 return left.success&&right.success&&left.data.profileId===right.data.profileId&&left.data.zoneId===right.data.zoneId&&left.data.polygonHash===right.data.polygonHash;
}
/** Conservative exclusion policy: even touching boundaries are ambiguous.
 * Coordinates must already have passed parseTemporalZone. */
export function temporalZonesIntersect(a:TemporalZone,b:TemporalZone):boolean{
 const cross=(p:typeof a.polygon[number],q:typeof p,r:typeof p)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
 const on=(p:typeof a.polygon[number],q:typeof p,r:typeof p)=>Math.abs(cross(p,q,r))<1e-12&&r.x>=Math.min(p.x,q.x)&&r.x<=Math.max(p.x,q.x)&&r.y>=Math.min(p.y,q.y)&&r.y<=Math.max(p.y,q.y);
 const inside=(p:typeof a.polygon[number],poly:typeof a.polygon)=>{let yes=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const q=poly[i]!,r=poly[j]!;if((q.y>p.y)!==(r.y>p.y)&&p.x<(r.x-q.x)*(p.y-q.y)/(r.y-q.y)+q.x)yes=!yes;}return yes;};
 for(let i=0;i<a.polygon.length;i++)for(let j=0;j<b.polygon.length;j++){const p=a.polygon[i]!,q=a.polygon[(i+1)%a.polygon.length]!,r=b.polygon[j]!,t=b.polygon[(j+1)%b.polygon.length]!;if(cross(p,q,r)*cross(p,q,t)<0&&cross(r,t,p)*cross(r,t,q)<0||on(p,q,r)||on(p,q,t)||on(r,t,p)||on(r,t,q))return true;}
 return inside(a.polygon[0]!,b.polygon)||inside(b.polygon[0]!,a.polygon);
}
/** Resolve only from the authorized organization/camera's active profile. Never
 * accept polygon, profile or context hashes from Agent/browser requests. */
export async function resolveTemporalZone(admin:Pick<SupabaseClient,"from">,sequence:PdvTemporalSequence):Promise<TemporalZone|null>{
 const signal=AbortSignal.timeout(5000);
 try{
  const zone=await admin.from("camera_zones").select("camera_profile_id,polygon,zone_type").eq("organization_id",sequence.organizationId).eq("id",sequence.zoneId).abortSignal(signal).maybeSingle();
  if(zone.error||!zone.data||zone.data.zone_type!=="service")return null;
  const profile=await admin.from("camera_profiles").select("id").eq("organization_id",sequence.organizationId).eq("camera_id",sequence.cameraId).eq("id",zone.data.camera_profile_id).eq("is_active",true).abortSignal(signal).maybeSingle();
  if(profile.error||!profile.data)return null;
  const service=parseTemporalZone(String(profile.data.id),sequence.zoneId,zone.data.polygon);
  const ignores=await admin.from("camera_zones").select("id,organization_id,camera_profile_id,zone_type,polygon").eq("organization_id",sequence.organizationId).eq("camera_profile_id",profile.data.id).eq("zone_type","ignore").limit(101).abortSignal(signal);
  if(ignores.error||!Array.isArray(ignores.data)||ignores.data.length>100)return null;
  for(const ignored of ignores.data){
   if(ignored.organization_id!==sequence.organizationId||ignored.camera_profile_id!==profile.data.id||ignored.zone_type!=="ignore")return null;
   const exclusion=parseTemporalZone(String(profile.data.id),String(ignored.id),ignored.polygon);
   if(temporalZonesIntersect(service,exclusion))return null;
  }
  return service;
 }catch{return null;}
}
/** Lossless mask after resizing: pixels outside the polygon are exactly black.
 * Bounded decoded pixels, output dimensions/bytes and iterations. No SVG/URL. */
export async function maskTemporalZoneImage(bytes:Buffer,zone:TemporalZone,signal?:AbortSignal,maxOutputBytes=262144):Promise<Buffer>{
 const validated=parseTemporalZone(zone.context.profileId,zone.context.zoneId,zone.polygon);
 if(!sameTemporalZone(validated.context,zone.context)||bytes.length<8||bytes.length>262144||signal?.aborted||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1024||maxOutputBytes>262144)throw new Error("pdv_temporal_zone_invalid");
 const {default:sharp}=await import("sharp");
 for(const width of [1024,768,512,384,256,128,64]){
  if(signal?.aborted)throw new Error("pdv_temporal_zone_deadline");
  const decoded=await sharp(bytes,{limitInputPixels:4194304,failOn:"warning"}).rotate().resize({width,height:width,fit:"inside",withoutEnlargement:true}).removeAlpha().toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  const {width:w,height:h,channels}=decoded.info;if(channels!==3||w<2||h<2)throw new Error("pdv_temporal_image_invalid");
  const masked=Buffer.alloc(w*h*3);
  for(let y=0;y<h;y++){
   const yy=(y+0.5)/h,xs:number[]=[];
   for(let i=0;i<validated.polygon.length;i++){
    const a=validated.polygon[i]!,b=validated.polygon[(i+1)%validated.polygon.length]!;
    if((a.y<=yy&&b.y>yy)||(b.y<=yy&&a.y>yy))xs.push(a.x+(yy-a.y)*(b.x-a.x)/(b.y-a.y));
   }
   xs.sort((a,b)=>a-b);
   for(let i=0;i+1<xs.length;i+=2){const start=Math.max(0,Math.ceil(xs[i]!*w-0.5)),end=Math.min(w,Math.ceil(xs[i+1]!*w-0.5));if(end>start)decoded.data.copy(masked,(y*w+start)*3,(y*w+start)*3,(y*w+end)*3);}
  }
  const result=await sharp(masked,{raw:{width:w,height:h,channels:3}}).png({compressionLevel:9}).toBuffer();
  if(result.length<=maxOutputBytes)return result;
 }
 throw new Error("pdv_temporal_mask_limit");
}
