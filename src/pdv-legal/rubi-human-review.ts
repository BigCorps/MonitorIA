import {z} from "zod";

export const reviewDecisions={
 checked:"Conferi as imagens",
 recheck:"Rever possível diferença",
 unclear:"Imagens inconclusivas",
 reopened:"Reabrir conferência",
} as const;
const decision=z.enum(["checked","recheck","unclear","reopened"]);
const revision=z.string().regex(/^[a-f0-9]{64}$/);
const units=z.number().int().min(0).max(9999).nullable();
export const periodReviewState=z.object({
 state:z.literal("ready"),source:revision,version:z.number().int().nonnegative(),changed:z.boolean(),
 decision:decision.nullable(),units,recordedAt:z.string().datetime({offset:true}).nullable(),
}).strict();
export type HumanReview=z.infer<typeof periodReviewState>;
export type SaveResult="idle"|"saved"|"invalid"|"conflict"|"unavailable";
export const parsePeriodDecision=(form:FormData)=>{
 const fields=["session","part","source","version","decision","units"];
 if(fields.some(k=>form.getAll(k).length>1))return null;
 const result=z.object({
  session:z.string().uuid(),part:z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine(n=>n<=450),source:revision,
  version:z.string().regex(/^(?:0|[1-9]\d{0,8})$/).transform(Number),
  decision,
  units:z.string().regex(/^(?:0|[1-9]\d{0,3})?$/).transform(v=>v===""?null:Number(v)),
 }).refine(x=>x.units===null||x.decision==="checked"||x.decision==="recheck").safeParse({
  session:form.get("session"),part:form.get("part"),source:form.get("source"),version:form.get("version"),
  decision:form.get("decision"),units:form.get("units")??"",
 });
 return result.success?result.data:null;
};
