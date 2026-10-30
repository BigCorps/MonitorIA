import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { verifyMonitoriaSignature } from './gateway-notification-contract';
const uuid=z.string().uuid();
export const MonitoriaResultQuerySchema=z.object({version:z.literal('monitoria.aviso.query.v1'),messageId:uuid,organizationId:uuid,requestDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type MonitoriaResultQuery=z.infer<typeof MonitoriaResultQuerySchema>;
export const MonitoriaResultSchema=z.object({version:z.literal('monitoria.aviso.result.v1'),messageId:uuid,organizationId:uuid,requestDigest:z.string().regex(/^[a-f0-9]{64}$/),channel:z.enum(['sms','whatsapp']),state:z.enum(['accepted','rejected','in_progress','ack_unknown']),revision:z.number().int().min(1),providerMessageId:z.string().regex(/^[A-Za-z0-9._:+=\/-]{1,200}$/).nullable(),reasonCode:z.enum(['authorization_denied','provider_rejected']).nullable(),duplicate:z.boolean()}).strict().superRefine((r,c)=>{if((r.state==='accepted')!==!!r.providerMessageId || (r.state==='rejected')!==!!r.reasonCode)c.addIssue({code:'custom',message:'invalid_outcome'});});
export type MonitoriaResult=z.infer<typeof MonitoriaResultSchema>;
export function monitoriaResultSignature(secret:string,timestamp:string,messageId:string,raw:string|Uint8Array){return createHmac('sha256',secret).update('monitoria-result-v1\n'+timestamp+'\n'+messageId+'\n').update(raw).digest('hex');}
// Dedicated domain separator prevents reflection of signed requests as outcomes.
export function verifyMonitoriaResultSignature(input:Parameters<typeof verifyMonitoriaSignature>[0]) {
 if(input.secret.length<32 || !/^\d{10}$/.test(input.timestamp) || !z.string().uuid().safeParse(input.messageId).success || !/^[a-f0-9]{64}$/i.test(input.received) || Math.abs((input.now??Date.now())-Number(input.timestamp)*1000)>300000)return false;
 const expected=Buffer.from(monitoriaResultSignature(input.secret,input.timestamp,input.messageId,input.rawBody),'hex');
 const actual=Buffer.from(input.received,'hex');return actual.length===expected.length && timingSafeEqual(expected,actual);
}

export function monitoriaQuerySignature(secret:string,timestamp:string,messageId:string,raw:string|Uint8Array){return createHmac('sha256',secret).update('monitoria-query-v1\nPOST\n/api/internal/monitoria-avisos/result\n'+timestamp+'\n'+messageId+'\n').update(raw).digest('hex');}
export function verifyMonitoriaQuerySignature(input:Parameters<typeof verifyMonitoriaSignature>[0]) {
 if(input.secret.length<32 || !/^\d{10}$/.test(input.timestamp) || !z.string().uuid().safeParse(input.messageId).success || !/^[a-f0-9]{64}$/i.test(input.received) || Math.abs((input.now??Date.now())-Number(input.timestamp)*1000)>300000)return false;
 const expected=Buffer.from(monitoriaQuerySignature(input.secret,input.timestamp,input.messageId,input.rawBody),'hex');const actual=Buffer.from(input.received,'hex');return actual.length===expected.length && timingSafeEqual(expected,actual);
}
