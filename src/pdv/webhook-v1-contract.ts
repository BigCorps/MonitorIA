import { z } from "zod";

const id = z.string().min(1).max(120).regex(/^[^\s\u0000-\u001f\u007f]+$/);
const date = z.string().datetime({ offset: true });
const money = z.number().int().nonnegative().safe();
const quantity = z.number().finite().nonnegative().max(1e8).refine(n => /^\d+(?:\.\d{1,6})?$/.test(n.toString()), "maximum six decimal places");
const label = z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/);
const item = z.object({
  line_id:id,product_id:id,barcode:id.nullable(),name:label,unit:label,
  quantity,cancelled_quantity:quantity,unit_price:money.nullable(),total_amount:money
}).strict().refine(x=>x.cancelled_quantity<=x.quantity,{path:["cancelled_quantity"],message:"cannot exceed quantity"});
const payment = z.object({
  id,method:z.enum(["pix","debit","credit","cash","other"]).nullable(),
  status:z.enum(["pending","approved","declined","cancelled","refunded","partially_refunded"]).nullable(),
  amount:money,refunded_amount:money.nullable(),paid_at:date.nullable()
}).strict().refine(x=>x.refunded_amount===null||x.refunded_amount<=x.amount,{path:["refunded_amount"],message:"cannot exceed amount"});
export const webhookV1 = z.object({
  schema_version:z.literal("1.0"), event_id:id,
  event:z.enum(["sale.started","sale.completed","sale.cancelled","payment.updated","item.removed","sale.abandoned"]),
  occurred_at:date,revision:z.number().int().positive().safe(),store_id:id,terminal_id:id,
  sale:z.object({
    id,started_at:date,completed_at:date.nullable(),cancelled_at:date.nullable(),abandoned_at:date.nullable(),
    status:z.enum(["open","pending_payment","paid","cancelled","abandoned"]),currency:z.literal("BRL"),
    total_amount:money,total_quantity:quantity.nullable(),items:z.array(item).max(500),payments:z.array(payment).max(100)
  }).strict()
}).strict().superRefine((x,ctx)=>{
  const s=x.sale;
  const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:z.ZodIssueCode.custom,path,message});
  const expected={"sale.started":"open","sale.completed":"paid","sale.cancelled":"cancelled","sale.abandoned":"abandoned"} as const;
  if(x.event in expected && s.status!==expected[x.event as keyof typeof expected])issue(["sale","status"],"inconsistent event and sale state");
  if(s.status==="paid"&&!s.completed_at)issue(["sale","completed_at"],"required for paid");
  if(s.status==="cancelled"&&!s.cancelled_at)issue(["sale","cancelled_at"],"required for cancelled");
  if(s.status==="abandoned"&&(!s.abandoned_at||s.completed_at||s.cancelled_at||s.payments.some(p=>p.status==="approved")))issue(["sale","status"],"abandoned requires ended unpaid session");
  if(s.status==="paid"&&!s.payments.some(p=>p.status==="approved"&&p.paid_at))issue(["sale","payments"],"paid requires confirmed payment");
  if(x.event==="item.removed"&&!s.items.some(i=>i.cancelled_quantity>0))issue(["sale","items"],"removed quantity required");
  if(new Set(s.items.map(i=>i.line_id)).size!==s.items.length)issue(["sale","items"],"duplicate line id");
  if(new Set(s.payments.map(p=>p.id)).size!==s.payments.length)issue(["sale","payments"],"duplicate payment id");
  const start=Date.parse(s.started_at), occurred=Date.parse(x.occurred_at);
  if(start>occurred)issue(["sale","started_at"],"cannot follow event");
  for(const k of ["completed_at","cancelled_at","abandoned_at"] as const){
    const v=s[k]; if(v&&(Date.parse(v)<start||Date.parse(v)>occurred))issue(["sale",k],"outside sale/event interval");
  }
});
export type WebhookV1Event=z.infer<typeof webhookV1>;
