import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {pdvDisplayAspect,type PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";
import {readObject} from "@/src/pdv-legal/uploaded-clip-recovery";

/** Only the explicitly configured, source-matched anamorphic image receives
 * a derived JPEG. Keep original evidence bytes and hashes untouched. The
 * caller must already have authorized access to this exact private object.
 * Other source ratios are passed through by the existing signed redirect. */
export async function correctedCameraImage(db:SupabaseClient,request:Request,input:{
 bucket:string;path:string;geometry:PdvMediaGeometry|undefined;id:string;maxBytes:number;sha256?:string|null;
}):Promise<Response|null>{
 const url=new URL(request.url);
 if(!input.geometry||url.searchParams.get("original")==="1")return null;
 const source=await readObject(db,input.bucket,input.path,input.maxBytes,"image/jpeg");
 if(!source)throw Error("camera_image_unavailable");
 if(input.sha256&&createHash("sha256").update(source).digest("hex")!==input.sha256)throw Error("camera_image_integrity");
 const image=sharp(source,{limitInputPixels:16_777_216,failOn:"warning"});
 const meta=await image.metadata();
 if(meta.format!=="jpeg"||!meta.width||!meta.height||(meta.pages??1)!==1)throw Error("camera_image_invalid");
 const ratio=pdvDisplayAspect(input.geometry,meta.width,meta.height);
 if(!ratio)return null;
 // Retain horizontal source pixels and reduce the vertically stretched
 // dimension. Do not invent higher resolution or crop away evidence.
 const height=Math.max(1,Math.round(meta.width/ratio));
 const data=await image.resize({width:meta.width,height,fit:"fill"}).jpeg({quality:92}).toBuffer();
 if(data.length>8*1024*1024)throw Error("camera_image_size");
 const headers=new Headers({"Content-Type":"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
 if(url.searchParams.get("download")==="1")headers.set("Content-Disposition",'attachment; filename="monitoria-'+input.id.replace(/[^a-zA-Z0-9_-]/g,"")+'.jpg"');
 return new Response(new Uint8Array(data),{headers});
}
