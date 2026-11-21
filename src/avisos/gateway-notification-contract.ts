import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const uuid=z.string().uuid();
export const AVISO_LABELS = {
 restricted_access:'Acesso a área restrita',camera_low_quality:'Imagem com baixa qualidade',process_incomplete:'Processo interrompido',session_long:'Permanência prolongada',object_removed:'Objeto retirado',opening_late:'Abertura fora do horário',establishment_opened:'Loja abriu',establishment_closed:'Loja fechou',probable_child:'Provável criança identificada',queue_excessive:'Fila acima do esperado',pdv_item_difference:'Possível diferença entre produtos observados e registrados no caixa',camera_offline:'Câmera desconectada',agent_offline:'Computador desconectado',storage_pressure:'Espaço de armazenamento reduzido',clip_failing:'Gravação indisponível',analysis_failing:'Análise não concluída',
} as const;
export const MONITORIA_TEMPLATE_BODY='O MonitorIA identificou um acontecimento correspondente ao aviso que você configurou.\n\n*Aviso:* {{1}}\n*Câmera:* {{2}}\n*Data e horário:* {{3}}\n\nToque no botão abaixo para consultar o acontecimento e as evidências disponíveis no seu painel.' as const;
export const MONITORIA_TEMPLATE_NAME='monitoria_aviso_operacional_v1' as const;
export const MonitoriaNotificationSchema=z.object({
  version:z.literal('monitoria.aviso.v1'),messageId:uuid, organizationId:uuid, ruleId:uuid, evidenceReceiptId:uuid,
  channel:z.enum(['sms','whatsapp']), phoneE164:z.string().regex(/^55[1-9][0-9]{9,10}$/),
  alertCode:z.enum(Object.keys(AVISO_LABELS) as [keyof typeof AVISO_LABELS,...(keyof typeof AVISO_LABELS)[]]),cameraId:uuid.nullable(),
  lastObservedAt:z.string().datetime({offset:true}),
  consentReference:uuid,
}).strict();
export type MonitoriaNotificationInput=z.infer<typeof MonitoriaNotificationSchema>;
export function monitoriaSignature(secret:string,timestamp:string,messageId:string,rawBody:string | Uint8Array) {
  return createHmac('sha256',secret).update('monitoria-request-v1\nPOST\n/api/internal/monitoria-avisos\n'+timestamp+'\n'+messageId+'\n').update(rawBody).digest('hex');
}
export function verifyMonitoriaSignature(input: {
  secret:string; timestamp:string; messageId:string; rawBody:string | Uint8Array; received:string; now?:number;
}) {
  if(input.secret.length<32 || !/^\d{10}$/.test(input.timestamp) || !uuid.safeParse(input.messageId).success ||
    !/^[0-9a-f]{64}$/i.test(input.received))return false;
  const millis=Number(input.timestamp)*1000;
  if(!Number.isFinite(millis)||Math.abs((input.now??Date.now())-millis)>5*60_000)return false;
  const expected=Buffer.from(monitoriaSignature(input.secret,input.timestamp,input.messageId,input.rawBody),'hex');
  const given=Buffer.from(input.received,'hex');
  return given.length===expected.length && timingSafeEqual(expected,given);
}
export function templateVariables(payload:MonitoriaNotificationInput) {
  const time=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(payload.lastObservedAt));
  return {name:MONITORIA_TEMPLATE_NAME,language:'pt_BR',body:[AVISO_LABELS[payload.alertCode],payload.cameraId ? 'Câmera monitorada' : 'Operação geral',time],
    buttonSuffix:payload.evidenceReceiptId};
}
/** Provider body prepared for the existing shared BigCorps sender; NEVER call until
 * durable consent, idempotency and a separately authorized live gate are implemented. */
export function whatsappTemplateRequest(payload:MonitoriaNotificationInput) {
  const x=templateVariables(payload);
  return {messaging_product:'whatsapp',to:payload.phoneE164,type:'template',template:{
    name:x.name,language:{code:x.language},components:[
      {type:'body',parameters:x.body.map(text=>({type:'text',text}))},
      {type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:x.buttonSuffix}]},
    ],
  }};
}
