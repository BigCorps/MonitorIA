import {z} from "zod";
const amount=z.string().regex(/^\d{1,11}\.\d{2}$/);
const qty=z.string().regex(/^\d{1,11}\.\d{3}$/);
const price=z.string().regex(/^\d{1,11}\.\d{4}$/);
const id=z.string().trim().min(1).max(80);
const instant=z.string().datetime({offset:true}).nullable();
const label=z.string().trim().min(1).max(200);
const item=z.object({lineId:id,productCode:id,name:label,unit:z.string().trim().min(1).max(20),
 quantity:qty,cancelledQuantity:qty,unitPrice:price,totalAmount:amount,discount:amount,
 recordedAt:instant,cancelledAt:instant}).strict();
const payment=z.object({lineId:id,code:id,label:label.nullable(),
 method:z.enum(["cash","pix","debit","credit","other","unknown"]),amount,change:amount,discount:amount}).strict();
/** Optional complete fiscal details. No personal, card or transaction IDs.
 * Each array is independently optional; unavailable data is not an empty receipt. */
export const localFiscalDetailsSchema=z.object({version:z.literal(1),
 items:z.array(item).min(1).max(100).optional(),
 payments:z.array(payment).min(1).max(20).optional(),
}).strict().refine(d=>!!d.items||!!d.payments);
// Webhook fields that the supplier does not report remain null, never synthetic zero.
const webhookItem=item.extend({lineId:z.string().min(1).max(120),productCode:z.string().min(1).max(120),
 unit:z.string().min(1).max(200),unitPrice:price.nullable(),discount:amount.nullable()});
const webhookPayment=payment.extend({lineId:z.string().min(1).max(120),change:amount.nullable(),
 discount:amount.nullable(),status:z.enum(["pending","approved","declined","cancelled","refunded","partially_refunded"]).nullable(),
 refundedAmount:amount.nullable(),paidAt:instant});
const webhookFiscalDetailsSchema=z.object({version:z.literal(2),
 items:z.array(webhookItem).min(1).max(500).optional(),
 payments:z.array(webhookPayment).min(1).max(100).optional(),
}).strict().refine(d=>!!d.items||!!d.payments);
const sharedFiscalDetailsSchema=z.union([localFiscalDetailsSchema,webhookFiscalDetailsSchema]);
export type LocalFiscalDetails=z.infer<typeof sharedFiscalDetailsSchema>;
const scaled=(s:string)=>BigInt(s.replace(".",""));
export function parseLocalFiscalDetails(raw:unknown,base:{registeredUnits:string;cancelledUnits:string;totalAmount:string|null}):LocalFiscalDetails|null{
 const parsed=sharedFiscalDetailsSchema.safeParse(raw);if(!parsed.success)return null;
 try{
 const d=parsed.data;
 if(d.items){
  if(new Set(d.items.map(i=>i.lineId)).size!==d.items.length)return null;
  let net=0n,cancelled=0n;
  for(const i of d.items){const q=scaled(i.quantity),c=scaled(i.cancelledQuantity);if(c>q)return null;net+=q-c;cancelled+=c;}
  if(net!==scaled(base.registeredUnits)||cancelled!==scaled(base.cancelledUnits))return null;
 }
 if(d.version===2&&d.payments){
  if(new Set(d.payments.map(p=>p.lineId)).size!==d.payments.length)return null;
  for(const p of d.payments)if(p.refundedAmount!==null&&scaled(p.refundedAmount)>scaled(p.amount))return null;
 }
 if(d.version===1&&d.payments){
  if(base.totalAmount===null||new Set(d.payments.map(p=>p.lineId)).size!==d.payments.length)return null;
  let net=0n;for(const p of d.payments){const a=scaled(p.amount),c=scaled(p.change);if(c>a)return null;net+=a-c;}
  if(net!==scaled(base.totalAmount))return null;
 }
 return d;
 }catch{return null;}
}
