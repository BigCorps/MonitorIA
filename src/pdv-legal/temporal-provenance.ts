import {z} from "zod";
import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from "./temporal-sequence";
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/);
/** The Agent reports measured source PTS only. UTC and approvals never belong
 * in this upload. A source manifest digest is not an MP4/JPEG digest. */
export const temporalSourceProvenanceSchema=z.object({version:z.literal(1),runId:id,
 source:z.literal("observed_segment_pts"),sourceManifestDigest:sha,
 maximumSourceGapMs:z.number().finite().positive().max(500),
 frames:z.array(z.object({evidenceId:id,sha256:sha,sourcePtsMs:z.number().finite().min(-1e12).max(1e12)}).strict()).min(2).max(64),
}).strict();
export type TemporalSourceProvenance=z.infer<typeof temporalSourceProvenanceSchema>;
export function validateTemporalSourceProvenance(raw:unknown,rawSequence:unknown,frames:readonly {evidenceId:string;sha256:string}[]):TemporalSourceProvenance{
 const p=temporalSourceProvenanceSchema.parse(raw),s:PdvTemporalSequence=pdvTemporalSequenceSchema.parse(rawSequence);
 if(p.frames.length!==s.frames.length||frames.length!==s.frames.length||s.frames[0]?.offsetMs!==0)throw new Error("pdv_temporal_provenance_invalid");
 const first=p.frames[0]!.sourcePtsMs;
 for(const [i,f] of p.frames.entries()){
  const original=frames[i]!,relative=s.frames[i]!;
  if(f.evidenceId!==original.evidenceId||f.sha256!==original.sha256||f.evidenceId!==relative.evidenceId||i>0&&f.sourcePtsMs<=p.frames[i-1]!.sourcePtsMs||Math.abs(f.sourcePtsMs-first-relative.offsetMs)>2)throw new Error("pdv_temporal_provenance_invalid");
 }
 return p;
}
