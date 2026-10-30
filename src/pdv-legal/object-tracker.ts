import { z } from "zod";
import type { DetectionFrame } from "./frame-crossings";

const object = z.object({box:z.tuple([z.number().min(0).max(1),z.number().min(0).max(1),z.number().min(0).max(1),z.number().min(0).max(1)]),confidence:z.number().min(0).max(1),classId:z.number().int().min(0).max(79)}).strict();
export const rawFramesSchema=z.array(z.object({timestamp:z.string().datetime({offset:true}),objects:z.array(object).max(500)}).strict()).min(2).max(12000);
export type RawObject=z.infer<typeof object>;
type Track={id:string;object:RawObject;last:number};
function overlap(a:RawObject,b:RawObject){
  const [x,y,r,s]=a.box,[u,v,w,t]=b.box;
  const intersection=Math.max(0,Math.min(r,w)-Math.max(x,u))*Math.max(0,Math.min(s,t)-Math.max(y,v));
  const area=(r-x)*(s-y)+(w-u)*(t-v)-intersection;
  return area>0?intersection/area:0;
}
/** Conservative IoU association. Ambiguity is recorded, never resolved by SKU/coupon. */
export function trackObjects(raw:unknown):{frames:DetectionFrame[];uncertainties:string[]}{
  const frames=rawFramesSchema.parse(raw),out:DetectionFrame[]=[];
  let previous=-Infinity,next=0;
  const active=new Map<string,Track>(),uncertain=new Set<string>();
  for(const frame of frames){
    const at=Date.parse(frame.timestamp);
    if(at<=previous)throw new Error("pdv_tracker_order");
    if(previous!==-Infinity&&at-previous>1000)uncertain.add("sampling_gap");
    previous=at;
    for(const [key,track] of active)if(at-track.last>1000){active.delete(key);uncertain.add("track_lost");}
    if(frame.objects.some(o=>o.box[2]<=o.box[0]||o.box[3]<=o.box[1]))throw new Error("pdv_tracker_box");
    const people=frame.objects.filter(o=>o.classId===0);
    const objects=frame.objects.filter(o=>o.classId!==0);
    const old=[...active.values()];
    const candidates=objects.map(o=>old.filter(t=>t.object.classId===o.classId&&overlap(o,t.object)>=.1));
    const used=new Set<string>(),visible:DetectionFrame["objects"][number][]=[];
    for(let i=0;i<objects.length;i++){
      const o=objects[i]!,matches=candidates[i]!;
      const disputed=matches.length>1 || matches.some(t=>candidates.filter(c=>c.some(m=>m.id===t.id)).length>1);
      const match=!disputed?matches[0]:undefined;
      const id=match?.id??"track-"+(++next);
      const occluded=disputed||objects.some((other,j)=>i!==j&&overlap(o,other)>.15)||people.some(p=>overlap(o,p)>.05);
      if(disputed)uncertain.add("identity_ambiguous");
      if(occluded)uncertain.add("occlusion");
      if(o.confidence<.9)uncertain.add("low_confidence");
      active.set(id,{id,object:o,last:at});used.add(id);
      visible.push({trackId:id,centerX:(o.box[0]+o.box[2])/2,centerY:(o.box[1]+o.box[3])/2,confidence:o.confidence,occluded});
    }
    // Any disappearance can hide a return or a second identical item. Keep the gap visible.
    for(const t of old)if(!used.has(t.id))uncertain.add("track_disappeared");
    out.push({timestamp:frame.timestamp,objects:visible});
  }
  return {frames:out,uncertainties:[...uncertain].sort()};
}
