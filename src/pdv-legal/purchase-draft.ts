import {z} from "zod";
const number=z.number().finite().min(0).max(1e12);
const short=z.string().max(200);
const line=z.object({position:z.string().regex(/^\d{1,4}$/),supplierCode:short,description:z.string().min(1).max(500),ean:short,taxEan:short,unit:short,taxUnit:short,quantity:number.positive(),taxQuantity:number.positive(),gross:number,discount:number,freight:number,insurance:number,other:number,ncm:short,cfop:short}).strict().refine(l=>l.discount<=l.gross);
const purchase=z.object({key:z.string().regex(/^\d{44}$/),supplier:short,supplierTaxId:z.string().regex(/^\d{14}$/),recipientTaxId:z.string().regex(/^\d{14}$/),number:short,lines:z.array(line).min(1).max(990)}).strict();
const decision=z.object({position:z.string().regex(/^\d{1,4}$/),factor:z.string().max(32),productCode:z.string().regex(/^(?:[1-9]\d{0,9})?$/),approved:z.boolean(),newProduct:z.boolean().optional(),allocations:z.array(z.object({branchCode:z.string().regex(/^[1-9]\d{0,9}$/),quantity:z.number().finite().positive().max(1e12)}).strict()).max(50).optional()}).strict();
export const purchaseDraftSchema=z.object({purchase,branchCode:z.string().regex(/^(?:[1-9]\d{0,9})?$/),decisions:z.array(decision).min(1).max(990),revision:z.number().int().min(0).max(2147483646)}).strict().superRefine((d,ctx)=>{
  const positions=new Set(d.purchase.lines.map(l=>l.position));
  if(positions.size!==d.purchase.lines.length||d.decisions.length!==positions.size||new Set(d.decisions.map(r=>r.position)).size!==positions.size||d.decisions.some(r=>!positions.has(r.position)))ctx.addIssue({code:"custom",message:"Itens inconsistentes"});
  for(const r of d.decisions){
    const factor=Number(r.factor);
    if(r.factor!==""&&(!/^\d+(?:\.\d+)?$/.test(r.factor)||!Number.isFinite(factor)||factor<=0||factor>10000))ctx.addIssue({code:"custom",message:"Fator inválido"});
    if(r.newProduct&&(r.productCode||r.approved))ctx.addIssue({code:"custom",message:"Produto novo exige cadastro e homologação"});
    if(r.approved&&(!r.factor||!r.productCode||!d.branchCode))ctx.addIssue({code:"custom",message:"Conferência exige produto, filial e fator"});
    const allocations=r.allocations??[];
    const source=d.purchase.lines.find(l=>l.position===r.position);
    const assigned=allocations.reduce((s,a)=>s+a.quantity,0);
    const available=(source?.quantity??0)*factor;
    if(new Set(allocations.map(a=>a.branchCode)).size!==allocations.length||(allocations.length>0&&(!r.factor||!Number.isFinite(available)||assigned>available+1e-7)))ctx.addIssue({code:"custom",message:"Distribuição excede a quantidade ou repete filial"});
    if(r.approved&&allocations.length>0&&Math.abs(assigned-available)>1e-7)ctx.addIssue({code:"custom",message:"Distribuição incompleta"});
  }
});
export type PurchaseDraft=z.infer<typeof purchaseDraftSchema>;
