import { z } from "zod";

export const temporalVersion = "monitoria-hybrid-temporal/1";
const evidence = z.object({
  requestId: z.string().regex(/^agent-[0-9a-f-]{36}-(0|[1-9]\d{0,2})$/),
  frameId: z.string().uuid().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  capturedAt: z.string().datetime({offset:true}),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const color = z.enum(["red","orange","yellow","green","blue","purple","pink","black","white","gray"]);
export const temporalSchema = z.object({
  schemaVersion: z.literal(temporalVersion),
  observations: z.array(z.object({
    factIndex:z.number().int().min(0).max(79), evidence:z.array(evidence).min(2).max(3),
  }).strict()).max(32),
  appearance: z.array(z.object({
    localTrackId:z.string().regex(/^[0-9a-f]{32}$/),
    clothing:z.array(z.object({
      region:z.enum(["upper","lower"]), color, fraction:z.number().min(.72).max(1), evidence:z.array(evidence).length(3),
    }).strict()).min(1).max(2),
  }).strict()).max(12),
  limitations:z.array(z.enum(["sampled_evidence","detector_can_miss_objects","appearance_estimate",
    "appearance_unknown","coverage_incomplete"])).min(2).max(5),
}).strict();

type Temporal = z.infer<typeof temporalSchema>;
type Fact = {ruleCode:string|null;type:string;observedClass:string|null;ruleId:string|null;firstObservedAt:string;lastObservedAt:string};
const lineTypes = new Set(["person_entered","person_exited","vehicle_entered","vehicle_exited"]);
const zoneCodes = new Set(["dwell","occupancy","possible_queue","restricted_presence"]);
const unique = <T>(values:T[]) => new Set(values).size===values.length;

export function validTemporal(view:Temporal, facts:Fact[], request:string, from:number, to:number, hasGaps:boolean, selectedFrames:number) {
  const seen = new Map<string,string>();
  const sampleValid = (items:z.infer<typeof evidence>[]) => unique(items.map(x=>x.sha256)) && items.every((x,i) => {
    const t=Date.parse(x.capturedAt);
    const key=JSON.stringify(x);
    if(!x.requestId.startsWith(request+"-") || Number(x.requestId.slice(request.length+1))>=128 ||
      t<from || t>to || i>0 && t<=Date.parse(items[i-1].capturedAt) ||
      (seen.has(x.frameId)&&seen.get(x.frameId)!==key)) return false;
    seen.set(x.frameId,key);
    return true;
  });
  if (!unique(view.observations.map(x=>x.factIndex)) || !unique(view.appearance.map(x=>x.localTrackId)) ||
      !unique(view.limitations) || !view.limitations.includes("sampled_evidence") ||
      !view.limitations.includes("detector_can_miss_objects") ||
      view.limitations.includes("coverage_incomplete")!==hasGaps ||
      view.limitations.includes("appearance_estimate")!==Boolean(view.appearance.length) ||
      view.limitations.includes("appearance_unknown")===Boolean(view.appearance.length)) return false;
  const observationsValid = view.observations.every(x=>{
    const fact=facts[x.factIndex];
    if (!fact?.ruleCode || !sampleValid(x.evidence) ||
      x.evidence[0].capturedAt!==fact.firstObservedAt || x.evidence.at(-1)!.capturedAt!==fact.lastObservedAt) return false;
    if (fact.ruleCode==="line_crossing") return Boolean(fact.ruleId) && lineTypes.has(fact.type)
      && (fact.type.startsWith("person") ? fact.observedClass==="person" :
        ["car","truck","bus","motorcycle","bicycle"].includes(fact.observedClass??""));
    if (zoneCodes.has(fact.ruleCode)) return Boolean(fact.ruleId)
      && fact.type===(fact.ruleCode==="restricted_presence"?"zone_intrusion":"other");
    return fact.ruleCode==="visual_change" && !fact.ruleId && x.evidence.length===3
      && (fact.type==="object_moved" && Boolean(fact.observedClass) && fact.observedClass!=="person"
        || fact.type==="other" && fact.observedClass==="person");
  });
  return observationsValid && view.appearance.every(x=>unique(x.clothing.map(p=>p.region))
    && x.clothing.every(p=>sampleValid(p.evidence))) && seen.size<=selectedFrames;
}
