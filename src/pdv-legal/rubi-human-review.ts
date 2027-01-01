import {compareReviewedExit} from "../lib/visit-measured-units";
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
const periodFields=z.object({
 state:z.literal("ready"),source:revision,version:z.number().int().nonnegative(),changed:z.boolean(),
 decision:decision.nullable(),units,taken:units,returned:units,recordedAt:z.string().datetime({offset:true}).nullable(),
}).strict();
export const periodReviewState=periodFields.refine(v=>(!v.changed||v.decision===null)&&(canCount(v.decision)||
 (v.units===null&&v.taken===null&&v.returned===null)));
export type HumanReview=z.infer<typeof periodReviewState>;
export type SaveResult="idle"|"saved"|"invalid"|"conflict"|"claimed"|"unavailable";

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

const receipt=z.object({
 key:revision,channel:z.enum(["tef","ecommerce","unknown"]),at:z.string().datetime({offset:true}),
 paidCents:z.string().regex(/^[0-9]{1,14}$/),paidQuantityMilli:z.string().regex(/^[1-9][0-9]{0,13}$/),claimed:z.boolean(),
 items:z.array(z.object({name:z.string().min(1).max(200),quantityMilli:z.string().regex(/^[1-9][0-9]{0,11}$/),
  occurrences:z.number().int().min(1).max(10000)}).strict()).min(1).max(200),
}).strict();
const receiptKeys=z.array(revision).max(32).refine(xs=>new Set(xs).size===xs.length);
export const linkedReviewState=z.object({...periodFields.shape,
 links:receiptKeys,choices:z.array(receipt).max(999),comparable:z.boolean(),
}).strict().refine(value=>{
 const {links,choices,comparable,...base}=value;
 if(!periodReviewState.safeParse(base).success||new Set(choices.map(r=>r.key)).size!==choices.length)return false;
 if(!links.length)return !comparable;
 const selected=choices.filter(r=>links.includes(r.key));
 return canCount(base.decision)&&base.units!==null&&!base.changed&&selected.length===links.length&&
  !selected.some(r=>r.claimed)&&(!comparable||!!compareReviewedExit(base.units,selected,true));
});
export type LinkedReview=z.infer<typeof linkedReviewState>;
export type ReceiptChoice=LinkedReview["choices"][number];

export const receiptChannels:Record<ReceiptChoice["channel"],string>={
 tef:"Caixa",ecommerce:"Aplicativo",unknown:"Canal não informado",
};

export function parseLinkedDecision(form:FormData){
 const base=parsePeriodDecision(form),links=receiptKeys.safeParse(form.getAll("receipt"));
 const flag=(name:string)=>form.getAll(name).length===1&&form.get(name)==="yes";
 if(!base||!links.success||!flag("linkVersion")||
    ["comparable","confirmed","removeLinks"].some(k=>form.has(k)&&!flag(k)))return null;
 const comparable=flag("comparable");
 if(links.data.length){
  if(!canCount(base.decision)||base.units===null||!flag("confirmed")||flag("removeLinks"))return null;
 }else if(comparable||flag("confirmed"))return null;
 return {...base,links:links.data,comparable,removeLinks:flag("removeLinks")};
}
