import {NextResponse} from "next/server";
import {z} from "zod";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {isValidAnswers,classifyLead} from "@/src/lib/marketing-qualification";
import {notifyQualificationLead} from "@/src/lib/marketing-lead-notification";

export const runtime="nodejs";

function persistedResponse(leadId: string, result: ReturnType<typeof classifyLead>, submissionId: string) {
 const response = NextResponse.json({ok:true,preview:false,saved:true,leadId,result});
 response.cookies.set("monitoria_qualification_session",submissionId,{
  httpOnly:true,secure:true,sameSite:"lax",path:"/",maxAge:60*60*24*30,
 });
 return response;
}
const schema=z.object({
 submissionId:z.string().uuid(),
 answers:z.unknown().refine(isValidAnswers,"Respostas inválidas"),
 leadName:z.string().trim().min(2).max(120),
 companyName:z.string().trim().min(2).max(160),
 email:z.string().trim().toLowerCase().email().max(254),
 whatsapp:z.string().trim().min(10).max(40).regex(/^[+\d()\s-]+$/),
 contactConsent:z.literal(true),
 marketingOptin:z.boolean(),
 measurementConsent:z.boolean().optional().default(false),
 website:z.string().max(200).optional().default(""),
 startedAt:z.number().int().positive(),
 acquisition:z.object({
  utm_source:z.string().max(120).optional(),
  utm_medium:z.string().max(120).optional(),
  utm_campaign:z.string().max(160).optional(),
  utm_content:z.string().max(160).optional(),
  fbp:z.string().max(250).optional(),
  fbc:z.string().max(250).optional(),
  referrer:z.string().max(500).optional(),
 }).strict(),
}).strict();

export async function POST(request:Request){
 const origin=request.headers.get("origin");
 if(origin && origin!==new URL(request.url).origin)return NextResponse.json({error:"Origem não permitida."},{status:403});
 const size=Number(request.headers.get("content-length")||0);
 if(size>12000)return NextResponse.json({error:"Dados excedem o tamanho permitido."},{status:413});
 let body:unknown;
 try {body=await request.json();} catch {return NextResponse.json({error:"Dados inválidos."},{status:400});}
 const parsed=schema.safeParse(body);
 if(!parsed.success)return NextResponse.json({error:"Confira as respostas e os dados de contato."},{status:400});
 const input=parsed.data;
 const elapsed=Date.now()-input.startedAt;
 if(input.website || elapsed<1200 || elapsed>24*60*60*1000) {
  return NextResponse.json({error:"Não foi possível validar o envio. Atualize e tente novamente."},{status:400});
 }
 if(!isValidAnswers(input.answers))return NextResponse.json({error:"Respostas inválidas."},{status:400});
 const result=classifyLead(input.answers);
 // Zero gravações, notificações ou eventos comerciais no ambiente Preview.
 if(process.env.VERCEL_ENV!=="production")return NextResponse.json({ok:true,preview:true,saved:false,result});
 if(process.env.MONITORIA_LEAD_QUALIFICATION_ENABLED!=="true")return NextResponse.json({ok:true,preview:false,saved:false,pending:true,result});
 try {
  const admin=createAdminClient();

  // O mesmo operador comercial ativo selecionado pela landing VIP.
  const {data:operator,error:operatorError}=await admin.from("sales_operators")
   .select("id,name,email")
   .eq("active",true)
   .order("created_at",{ascending:true})
   .limit(1).maybeSingle();
  if(operatorError){
   console.error("qualification_seller_lookup",operatorError.code);
   return NextResponse.json({error:"Não conseguimos registrar agora. Tente novamente."},{status:503});
  }

  // submission_id é a chave idempotente: reenviar não gera um segundo e-mail.
  const {data:existing,error:existingError}=await admin.from("marketing_lead_qualifications")
   .select("id,answers").eq("submission_id",input.submissionId).maybeSingle();
  if(existingError){
   console.error("qualification_existing_lookup",existingError.code);
   return NextResponse.json({error:"Não conseguimos registrar agora. Tente novamente."},{status:503});
  }
  if(existing){
   const savedResult=isValidAnswers(existing.answers)?classifyLead(existing.answers):result;
   return persistedResponse(String(existing.id),savedResult,input.submissionId);
  }

  const payload={
   submission_id:input.submissionId,sales_operator_id:operator?.id||null,
   landing_session_id:input.submissionId,
   measurement_consent:input.measurementConsent,
   fbp:input.measurementConsent && /^fb\.1\.\d+\.[\w-]+$/.test(input.acquisition.fbp||"")
     ? input.acquisition.fbp : null,
   fbc:input.measurementConsent && /^fb\.1\.\d+\.[\w-]+$/.test(input.acquisition.fbc||"")
     ? input.acquisition.fbc : null,
   lead_name:input.leadName,company_name:input.companyName,
   lead_email:input.email,whatsapp:input.whatsapp,
   answers:input.answers,grade:result.grade,next_action:result.next,compatibility:result.compatibility,
   contact_consent:true,marketing_optin:input.marketingOptin,
   utm_source:input.acquisition.utm_source||null,utm_medium:input.acquisition.utm_medium||null,
   utm_campaign:input.acquisition.utm_campaign||null,utm_content:input.acquisition.utm_content||null,
   referrer:input.acquisition.referrer||null,
  };
  const {data,error}=await admin.from("marketing_lead_qualifications")
   .insert(payload).select("id").single();

  if(error?.code==="23505"){
   const {data:duplicate}=await admin.from("marketing_lead_qualifications")
    .select("id,answers").eq("submission_id",input.submissionId).maybeSingle();
   if(duplicate){
    const savedResult=isValidAnswers(duplicate.answers)?classifyLead(duplicate.answers):result;
    return persistedResponse(String(duplicate.id),savedResult,input.submissionId);
   }
  }
  if(error||!data?.id){
   console.error("qualification_persist_failed",error?.code||"missing_id");
   return NextResponse.json({error:"Não conseguimos registrar agora. Tente novamente ou fale no WhatsApp."},{status:503});
  }

  // Todos os leads entram na mesma caixa comercial. O assunto indica a prioridade.
  // Como no VIP, enviamos alerta ao vendedor e confirmação ao próprio interessado.
  const deliveries=await notifyQualificationLead({
   id:String(data.id),name:input.leadName,company:input.companyName,
   email:input.email,whatsapp:input.whatsapp,answers:input.answers,
   grade:result.grade,sellerName:operator?.name||null,sellerEmail:operator?.email||null,
  });
  if(!deliveries.seller.ok)console.error("qualification_seller_email",deliveries.seller.error);
  if(!deliveries.lead.ok)console.error("qualification_lead_confirmation",deliveries.lead.error);
  return persistedResponse(String(data.id),result,input.submissionId);
 } catch(error){
  console.error("qualification_submit_error",error instanceof Error?error.name:"unknown");
  return NextResponse.json({error:"Não conseguimos registrar agora. Tente novamente ou fale no WhatsApp."},{status:503});
 }
}
