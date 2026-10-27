import {createHash} from "node:crypto";
import {z} from "zod";
import {pilotManifestSchema,type PilotManifest} from "./pilot-manifest";

const verifiedClip=z.object({assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),clipStartedAt:z.string().datetime({offset:true}),timingVerified:z.literal(true)}).strict();
/** No paths, signed URLs or volatile execution deadline may be persisted here.
 * Verification is supplied by an authorized resolver, not inferred from the
 * requested clip interval. This schema does not itself establish authorization. */
export const visualJobSpecSchema=pilotManifestSchema.omit({deadline:true,clips:true}).extend({clips:z.array(verifiedClip).min(1).max(12)}).strict().superRefine((value,ctx)=>{
 if(new Set(value.clips.map(c=>c.assetId)).size!==value.clips.length)ctx.addIssue({code:"custom",message:"duplicate_evidence"});
 if(value.sales.some(s=>s.branchId!==value.branchId||s.terminalId!==value.terminalId))ctx.addIssue({code:"custom",message:"sale_scope"});
 const start=Date.parse(value.startedAt),end=Date.parse(value.endedAt);
 if(end<=start||end-start>30*60000)ctx.addIssue({code:"custom",message:"session_time"});
});
export type VisualJobSpec=z.infer<typeof visualJobSpecSchema>;
export type VerifiedClipTiming=Readonly<{assetId:string;sha256:string;clipStartedAt:string}>;
function bounded(value:unknown):void {
 const text=JSON.stringify(value);
 if(typeof text!=="string"||Buffer.byteLength(text,"utf8")>2*1024*1024)throw new Error("pdv_visual_spec_limit");
}
function canonical(v:unknown):string {
 if(v===null||typeof v!=="object")return JSON.stringify(v);
 if(Array.isArray(v))return `[${v.map(canonical).join(",")}]`;
 const r=v as Record<string,unknown>;
 return `{${Object.keys(r).sort().map(k=>`${JSON.stringify(k)}:${canonical(r[k])}`).join(",")}}`;
}
function frozen<T>(value:T):T {
 if(value&&typeof value==="object"){for(const v of Object.values(value))frozen(v);Object.freeze(value);}
 return value;
}
export function createVisualJobSpec(raw:unknown,verifiedTimings:readonly VerifiedClipTiming[]):VisualJobSpec {
 bounded(raw);
 const manifest=pilotManifestSchema.parse(raw);
 if(verifiedTimings.length!==manifest.clips.length||new Set(verifiedTimings.map(c=>c.assetId)).size!==verifiedTimings.length)throw new Error("pdv_visual_timing_unverified");
 const {deadline:_,clips,...base}=manifest;
 const evidence=clips.map(clip=>{
   const verified=verifiedTimings.find(c=>c.assetId===clip.assetId);
   if(!verified||verified.sha256!==clip.sha256||verified.clipStartedAt!==clip.clipStartedAt)throw new Error("pdv_visual_timing_unverified");
   return {assetId:clip.assetId,sha256:clip.sha256,clipStartedAt:clip.clipStartedAt,timingVerified:true as const};
 });
 return frozen(visualJobSpecSchema.parse({...base,clips:evidence}));
}
export function visualJobSpecDigest(raw:unknown):string {
 bounded(raw);
 const value=visualJobSpecSchema.parse(raw);
 if(Buffer.byteLength(JSON.stringify(value),"utf8")>2*1024*1024)throw new Error("pdv_visual_spec_limit");
 return createHash("sha256").update(canonical(value)).digest("hex");
}
/** Paths must come from a trusted downloader after checksum verification. */
export function hydrateVisualJobSpec(raw:unknown,localEvidence:readonly Readonly<{assetId:string;sha256:string;filePath:string}>[],deadline:string):PilotManifest {
 bounded(raw);
 const spec=visualJobSpecSchema.parse(raw);
 if(localEvidence.length!==spec.clips.length||new Set(localEvidence.map(c=>c.assetId)).size!==localEvidence.length)throw new Error("pdv_visual_evidence_mismatch");
 const clips=spec.clips.map(({timingVerified:_,...clip})=>{
   const local=localEvidence.find(c=>c.assetId===clip.assetId);
   if(!local||local.sha256!==clip.sha256)throw new Error("pdv_visual_evidence_mismatch");
   return {...clip,filePath:local.filePath};
 });
 return pilotManifestSchema.parse({...spec,clips,deadline});
}
