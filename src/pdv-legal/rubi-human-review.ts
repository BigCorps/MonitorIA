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
const canCount=(value:string|null)=>value==="checked"||value==="recheck";
export const periodReviewState=z.object({
 state:z.literal("ready"),source:revision,version:z.number().int().nonnegative(),changed:z.boolean(),
 decision:decision.nullable(),units,taken:units,returned:units,recordedAt:z.string().datetime({offset:true}).nullable(),
}).strict().refine(v=>(!v.changed||v.decision===null)&&(canCount(v.decision)||
 (v.units===null&&v.taken===null&&v.returned===null)));
export type HumanReview=z.infer<typeof periodReviewState>;
export type SaveResult="idle"|"saved"|"invalid"|"conflict"|"unavailable";

// A person can return something already in hand. A negative balance is
// meaningful, and no balance is evidence of how many units left the store.
export function periodMovementBalance({taken,returned}:Pick<HumanReview,"taken"|"returned">){
 return taken===null||returned===null?null:taken-returned;
}

const countInput=z.string().regex(/^(?:0|[1-9]\d{0,3})?$/).transform(v=>v===""?null:Number(v));
const submission=z.object({
 session:z.string().uuid(),part:z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine(n=>n<=450),source:revision,
 version:z.string().regex(/^(?:0|[1-9]\d{0,8})$/).transform(Number),
 decision,units:countInput,taken:countInput,returned:countInput,
}).refine(v=>canCount(v.decision)||(v.units===null&&v.taken===null&&v.returned===null));

export const parsePeriodDecision=(form:FormData)=>{
 const fields=["session","part","source","version","decision","units","taken","returned"];
 if(fields.some(k=>form.getAll(k).length>1))return null;
 const choice=form.get("decision");
 // Require all three controls for countable choices. A deliberate blank
 // clears a value. An old or incomplete form must not clear unseen fields.
 const missing=typeof choice==="string"&&canCount(choice)?null:"";
 const result=submission.safeParse({
  session:form.get("session"),part:form.get("part"),source:form.get("source"),version:form.get("version"),
  decision:choice,units:form.get("units")??missing,taken:form.get("taken")??missing,returned:form.get("returned")??missing,
 });
 return result.success?result.data:null;
};
