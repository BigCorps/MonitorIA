import {z} from "zod";
export const SALE_GALLERY_ROLES=["start","middle","end"] as const;
export type SaleGalleryRole=typeof SALE_GALLERY_ROLES[number];
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const entry=z.object({role:z.enum(SALE_GALLERY_ROLES),offsetMs:z.number().int().min(0).max(200000),sha256:hash,byteSize:z.number().int().min(1024).max(81920)}).strict();
const legacySchema=z.object({version:z.literal(1),videoSha256:hash,frames:z.array(entry).length(3)}).strict();
const productionSchema=z.object({version:z.literal(2),jobId:z.string().uuid(),videoSha256:hash,frames:z.array(entry).length(3)}).strict();
const schema=z.discriminatedUnion("version",[legacySchema,productionSchema]);
export type SaleGallery= z.infer<typeof schema>;
export function parseSaleGallery(raw:unknown,sourceSha:string|null|undefined):SaleGallery|null{
 const r=schema.safeParse(raw);
 if(!r.success||r.data.videoSha256!==sourceSha||r.data.frames.some((f,i)=>f.role!==SALE_GALLERY_ROLES[i]||(i>0&&f.offsetMs<=r.data.frames[i-1]!.offsetMs)))return null;
 return r.data;
}
export function saleGalleryPath(base:string,role:SaleGalleryRole,jobId?:string){
 if(jobId!==undefined&&!z.string().uuid().safeParse(jobId).success)throw Error("invalid_gallery_job");
 return base+".gallery-"+(jobId?jobId+"-":"")+role+".jpg";
}
export function saleGalleryPaths(base:string,jobId?:string){return SALE_GALLERY_ROLES.map(role=>saleGalleryPath(base,role,jobId));}
type Part={id:string;requested_start_at:string;requested_end_at:string;content_sha256:string|null;display_gallery:unknown};
export type GalleryImage={saleClipId:string;galleryRole:SaleGalleryRole};
/** Preserve the first/middle/last of the entire receipt, not of each part.
 * The middle is chosen by time, never by number of AI observations. */
export function receiptGallery(parts:readonly Part[]):GalleryImage[]{
 if(!parts.length)return [];
 const list=parts.map(p=>({p,g:parseSaleGallery(p.display_gallery,p.content_sha256),start:Date.parse(p.requested_start_at),end:Date.parse(p.requested_end_at)}));
 if(list.some(x=>!x.g||!Number.isFinite(x.start)||!Number.isFinite(x.end)||x.end<=x.start))return [];
 const frames=list.flatMap(x=>x.g!.frames.map(f=>({saleClipId:x.p.id,galleryRole:f.role,time:x.start+f.offsetMs}))).sort((a,b)=>a.time-b.time);
 if(frames.length<3)return [];
 const target=(Math.min(...list.map(x=>x.start))+Math.max(...list.map(x=>x.end)))/2;
 const first=frames[0]!,last=frames.at(-1)!;
 const middle=frames.slice(1,-1).reduce((best,f)=>Math.abs(f.time-target)<Math.abs(best.time-target)?f:best);
 return [first,middle,last].map(({saleClipId,galleryRole})=>({saleClipId,galleryRole}));
}
