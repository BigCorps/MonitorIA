import {z} from "zod";

export const v4Count=z.number().int().min(0).max(100).nullable();
export const v4FiscalSchema=z.object({
 registeredUnits:z.number().int().min(0).max(1000),
 cancelledUnits:z.number().int().min(0).max(1000),
 hasPaymentRecord:z.boolean(),
 isReversed:z.boolean(),
 revision:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type V4Fiscal=z.infer<typeof v4FiscalSchema>;
export const v4FinalSchema=z.object({
 state:z.enum(["compatible","difference","unverified"]),
 found:v4Count,
 summary:z.string().min(1).max(500),
 fiscal:v4FiscalSchema,
 method:z.enum(["independent_agreement","contextual_review","insufficient_evidence","cancelled_operation"]),
}).strict();
export type V4Final=z.infer<typeof v4FinalSchema>;

export const makeV4ContextualOutput=(maxFrames=12)=>z.object({
 visibility:z.enum(["sufficient","partial","insufficient"]),
 distinctGroups:z.array(z.object({
  description:z.string().min(1).max(160),
  quantity:z.number().int().min(1).max(100),
  frameNumbers:z.array(z.number().int().min(1).max(maxFrames)).min(2).max(maxFrames),
 }).strict()).max(20),
 zeroObserved:z.boolean(),
 zeroEvidenceFrames:z.array(z.number().int().min(1).max(maxFrames)).max(maxFrames),
 uncertainty:z.enum(["none","occlusion","identity_ambiguous","incomplete_sequence","other"]),
}).strict();
export const v4ContextualOutput=makeV4ContextualOutput();
export type V4ContextualOutput=z.infer<typeof v4ContextualOutput>;

const validCount=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0&&n<=100;
function evidenceCount(raw:unknown,frameCount:number,allowPartial:boolean,maxFrames=12):number|null{
 if(!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>24)return null;
 const checked=makeV4ContextualOutput(maxFrames).safeParse(raw);
 if(!checked.success||!Number.isInteger(frameCount)||frameCount<2||frameCount>maxFrames)return null;
 const value=checked.data;
 if(value.visibility==="insufficient"||(!allowPartial&&(value.visibility!=="sufficient"||value.uncertainty!=="none")))return null;
 const references=(numbers:readonly number[])=>new Set(numbers).size>=2&&numbers.every(n=>n<=frameCount);
 if(value.zeroObserved)return value.visibility==="sufficient"&&value.uncertainty==="none"&&value.distinctGroups.length===0&&references(value.zeroEvidenceFrames)?0:null;
 if(value.zeroEvidenceFrames.length||!value.distinctGroups.length)return null;
 const seen=new Set<string>();
 let total=0;
 for(const group of value.distinctGroups){
  if(!references(group.frameNumbers))return null;
  const key=group.description.trim().toLocaleLowerCase("pt-BR")+"|"+[...new Set(group.frameNumbers)].sort((a,b)=>a-b).join(",");
  if(seen.has(key))return null;
  seen.add(key);total+=group.quantity;
 }
 return validCount(total)?total:null;
}

export const contextualEvidenceCount=(raw:unknown,frameCount:number,maxFrames=12)=>evidenceCount(raw,frameCount,false,maxFrames);
export const contextualObservedCount=(raw:unknown,frameCount:number,maxFrames=12)=>evidenceCount(raw,frameCount,true,maxFrames);

/** The fiscal record is used only for routing, not the blind count. */
export function matchesPaidFiscalCount(fiscal:V4Fiscal|null|undefined,count:unknown):boolean{
 return !!fiscal&&fiscal.hasPaymentRecord&&!fiscal.isReversed&&fiscal.cancelledUnits===0&&validCount(count)&&Number(count)>0&&count===fiscal.registeredUnits;
}
export function requiresContextualReview(input:{
 fiscal:V4Fiscal|null; qwen:number|null; qwenLimited:boolean;
 luna:number|null; lunaLimited:boolean; simultaneous:number|null;
}):boolean{
 const {fiscal,qwen,luna,simultaneous}=input;
 if(!fiscal)return false; // no usable receipt: never send invented context
 if(matchesPaidFiscalCount(fiscal,qwen)||matchesPaidFiscalCount(fiscal,luna)||matchesPaidFiscalCount(fiscal,simultaneous))return false;
 return fiscal.isReversed||!fiscal.hasPaymentRecord||fiscal.cancelledUnits>0||
  input.qwenLimited||input.lunaLimited||!validCount(qwen)||!validCount(luna)||
  qwen!==luna||qwen!==fiscal.registeredUnits||simultaneous!==luna;
}

export function finalizeV4Sale(input:{
 fiscal:V4Fiscal; independentCount:number|null; contextualRequired:boolean;
 contextualCount:number|null; observedCount?:number|null; receiptUnchanged:boolean; completeVideo:boolean;
}):V4Final{
 const fiscal=input.fiscal;
 const unavailable=(summary:string,estimate:number|null=null):V4Final=>({state:"unverified",found:estimate,summary,fiscal,method:"insufficient_evidence"});
 if(!input.receiptUnchanged)return unavailable("O registro fiscal foi atualizado durante a conferência. É necessária uma nova análise.");
 if(!input.completeVideo)return unavailable("A gravação não cobre todos os trechos do atendimento. Confira o vídeo.");
 if(fiscal.isReversed)return unavailable("Venda estornada no caixa. Confira o atendimento no vídeo.");
 const found=input.contextualRequired?(input.contextualCount??(matchesPaidFiscalCount(fiscal,input.observedCount)?input.observedCount:null)):input.independentCount;
 const method=input.contextualRequired?"contextual_review":"independent_agreement";
 if(fiscal.registeredUnits===0&&fiscal.cancelledUnits>0){
  return {state:"difference",found:validCount(found)?found:validCount(input.observedCount)&&input.observedCount>0?input.observedCount:null,summary:"Operação com produtos cancelados e nenhuma unidade vendida. Confira o atendimento no vídeo; isso não indica perda.",fiscal,method:"cancelled_operation"};
 }
 if(!fiscal.hasPaymentRecord)return unavailable("O registro fiscal não confirma pagamento. Confira o atendimento.");
 if(!validCount(found)){
  const estimated=input.observedCount;
  if(validCount(estimated)&&estimated>0)return unavailable(`A IA estimou ${estimated} produto(s) nas imagens; a contagem pode estar incompleta ou imprecisa. O caixa registrou ${fiscal.registeredUnits}. Confira o vídeo para concluir.`,estimated);
  return unavailable("Não foi possível determinar a quantidade de produtos com segurança nas imagens. Confira o vídeo.");
 }
 if(found!==fiscal.registeredUnits)return {state:"difference",found,summary:`Foram identificados ${found} produto(s) nas imagens e ${fiscal.registeredUnits} registrado(s) no caixa. A diferença é indicativa; confira o vídeo antes de concluir.`,fiscal,method};
 return {state:"compatible",found,summary:`A quantidade de ${found} produto(s) identificada nas imagens é compatível com o registro fiscal. Não comprova entrega.`,fiscal,method};
}
