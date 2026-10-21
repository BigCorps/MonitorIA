import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const templates = {
 activation: { name: "monitoria_entregas_ativacao_v1", count: 2, header: "Materiais da sua ativação", button: "Ver materiais", text: "Olá, {{1}}! O check-up das câmeras e o kit de apoio à LGPD da sua conta MonitorIA estão disponíveis.\n\nUnidade: {{2}}.\nConsulte o relatório, as pendências identificadas e os documentos pelo botão abaixo. O acesso exige entrar na sua conta." },
 first_week: { name: "monitoria_resumo_primeira_semana_v1", count: 3, header: "Resumo da primeira semana", button: "Ver relatório", text: "Olá, {{1}}! O relatório da primeira semana da sua conta MonitorIA está disponível.\n\nUnidade: {{2}}.\nPeríodo: {{3}}.\nConsulte os registros disponíveis, a situação das câmeras e os pontos de atenção pelo botão abaixo. O acesso exige entrar na sua conta." },
 payment_5_days: { name: "monitoria_pagamento_5_dias_v1", count: 4, header: "Lembrete de pagamento", button: "Consultar pagamento", text: "Olá, {{1}}! O pagamento referente ao seu plano MonitorIA vence em 5 dias.\n\nReferência: {{2}}.\nValor: R$ {{3}}.\nVencimento: {{4}}.\n\nConsulte os detalhes e as opções de pagamento pelo botão abaixo. Se já pagou, desconsidere este lembrete." },
 payment_today: { name: "monitoria_pagamento_hoje_v1", count: 4, header: "Vencimento hoje", button: "Consultar pagamento", text: "Olá, {{1}}! O pagamento referente ao seu plano MonitorIA vence hoje.\n\nReferência: {{2}}.\nValor: R$ {{3}}.\nVencimento: {{4}}.\n\nConsulte os detalhes e as opções de pagamento pelo botão abaixo. Se já pagou, desconsidere este lembrete." },
} as const;
export const requestSchema = z.object({ version: z.literal("monitoria.customer-service.v1"), id: z.string().uuid(), organizationId: z.string().uuid() }).strict();
export const permitSchema = z.object({ id:z.string().uuid(), organizationId:z.string().uuid(), kind:z.enum(["activation","first_week","payment_5_days","payment_today"]), token:z.string().uuid(), phone:z.string().regex(/^55[1-9][0-9]{9,10}$/), parameters:z.array(z.string().min(1).max(200)).min(2).max(4),suffix:z.string().regex(/^dashboard\/(?:billing\?invoice=|entregas\?report=)[0-9a-f-]{36}$/i) }).strict();
export type Permit=z.infer<typeof permitSchema>;
export function signature(secret:string,timestamp:string,body:string){
 return createHmac("sha256",secret).update("monitoria.customer-service.v1\n"+timestamp+"\n"+body).digest("hex");
}
export function verifySignature(secret:string,timestamp:string,body:string,received:string,now=Date.now()){
 if(secret.length<32||!/^\d{10}$/.test(timestamp)||Math.abs(now/1000-Number(timestamp))>300||!/^[a-f0-9]{64}$/.test(received))return false;
 return timingSafeEqual(Buffer.from(signature(secret,timestamp,body),"hex"),Buffer.from(received,"hex"));
}
export function directWindow(lastInbound:unknown,now=Date.now()){
 if(typeof lastInbound!=="string")return false;
 const t=Date.parse(lastInbound);return Number.isFinite(t)&&t<=now&&now-t<24*60*60*1000;
}
export function sendHour(now=new Date()){
 const h=Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",hour:"numeric",hourCycle:"h23"}).format(now));
 return h>=10&&h<19;
}
export function messageFor(permit:Permit,direct:boolean){
 const t=templates[permit.kind];
 if(permit.parameters.length!==t.count)throw Error("parameter_mismatch");
 const expected=permit.kind.startsWith("payment_")?"dashboard/billing?invoice=":"dashboard/entregas?report=";
 if(!permit.suffix.startsWith(expected))throw Error("destination_mismatch");
 if(direct){
  const text=t.text.replace(/\{\{(\d+)\}\}/g,(_,n)=>permit.parameters[Number(n)-1]);
  return {messaging_product:"whatsapp",to:permit.phone,type:"text",text:{preview_url:false,body:text.replace("pelo botão abaixo","pelo link abaixo")+"\n\nhttps://monitoria.cam/"+permit.suffix}};
 }
 return {messaging_product:"whatsapp",to:permit.phone,type:"template",template:{name:t.name,language:{code:"pt_BR"},components:[{type:"body",parameters:permit.parameters.map(text=>({type:"text",text}))},{type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:permit.suffix}]}]}};
}
export const privacySchema=z.object({controller:z.string().trim().min(2).max(160),contact:z.string().trim().min(3).max(160),purpose:z.string().trim().min(10).max(600),areas:z.string().trim().min(3).max(600),access:z.string().trim().min(3).max(300),retention:z.string().trim().min(3).max(300)}).strict();
export type PrivacyDetails=z.infer<typeof privacySchema>;
export function privacyKit(v:PrivacyDetails){
 return [
 {title:"Comunicado para a equipe",text:`${v.controller} informa que utiliza câmeras nas seguintes áreas: ${v.areas}. Finalidade: ${v.purpose}. O acesso é restrito a ${v.access}. Prazos e critérios de retenção: ${v.retention}. Dúvidas e solicitações sobre dados pessoais: ${v.contact}.\n\nO MonitorIA auxilia a organizar acontecimentos e evidências selecionadas. A gravação contínua permanece no equipamento local, conforme a instalação. Os resultados de IA exigem revisão humana antes de decisões relevantes; não realizamos reconhecimento facial para identidade civil. Não compartilhe imagens fora dos canais autorizados.`},
 {title:"Sinalização das áreas",text:`ÁREA MONITORADA POR CÂMERAS\nResponsável: ${v.controller}.\nFinalidade: ${v.purpose}.\nInformações e solicitações: ${v.contact}.`},
 {title:"Texto-base para assembleia",text:`Proposta para discussão: utilização do MonitorIA como apoio à consulta dos registros das câmeras de ${v.controller}, nas áreas ${v.areas}, para ${v.purpose}. Propõe-se restringir o acesso a ${v.access}, adotar os prazos e critérios ${v.retention} e disponibilizar o canal ${v.contact}. A gravação contínua permanece local e apenas evidências selecionadas são processadas na nuvem, conforme o serviço contratado. A IA pode errar e seus resultados devem ser conferidos. A proposta deve ser avaliada quanto à necessidade, proporcionalidade, base legal, segurança, custos e regras do condomínio, com registro da deliberação e responsáveis. Este texto não constitui ata nem aprovação da assembleia.`},
 ];
}
