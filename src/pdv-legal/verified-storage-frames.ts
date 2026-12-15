import "server-only";
import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {PDV_TEMPORAL_BUCKET} from "./temporal-ingestion";
import {mapTemporalFramesBounded} from "./temporal-bounded-frames";
const hash=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
// Batch signing is safe for immutable manifest objects: the exact bytes, size,
// MIME, scope and SHA-256 are checked before any masked image reaches the model.
export async function readManifestFrames<T extends {storagePath:string;byteSize:number;sha256:string}>(db:SupabaseClient,frames:readonly T[]){
 const signed=await db.storage.from(PDV_TEMPORAL_BUCKET).createSignedUrls(frames.map(f=>f.storagePath),90);
 if(signed.error||!signed.data||signed.data.length!==frames.length)throw Error("joint_frame_sign_unavailable");
 const urls=new Map(signed.data.map(x=>[x.path,x.signedUrl]));
 const base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
 return mapTemporalFramesBounded(frames,6,AbortSignal.timeout(25000),async(f,_i,signal)=>{
  const u=urls.get(f.storagePath);if(!u)throw Error("joint_frame_missing");
  const url=new URL(u);
  if(url.protocol!=="https:"||url.origin!==base.origin||!url.pathname.startsWith("/storage/v1/object/sign/"+PDV_TEMPORAL_BUCKET+"/"))throw Error("joint_frame_scope");
  const response=await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  if(!response.ok||response.headers.get("content-type")?.split(";")[0]!=="image/jpeg"){await response.body?.cancel();throw Error("joint_frame_missing");}
  const reader=response.body?.getReader();if(!reader)throw Error("joint_frame_missing");
  const bytes=Buffer.alloc(f.byteSize);let length=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;if(length+value.length>bytes.length){await reader.cancel();throw Error("joint_frame_digest");}bytes.set(value,length);length+=value.length;}}finally{reader.releaseLock();}
  if(length!==bytes.length||hash(bytes)!==f.sha256)throw Error("joint_frame_digest");
  return {...f,bytes};
 });
}
