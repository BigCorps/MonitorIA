import { z } from "zod";
export type SmsDelivery="accepted"|"rejected"|"unconfirmed";
const Receipt=z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const SmsCurrent=z.object({error:z.literal(false),response:z.object({data:z.object({id:Receipt,status:z.literal("processed")})})});
const SmsLegacy=z.object({error:z.literal(false),data:z.object({id:Receipt})});
/** Same provider acknowledgement contract as the homologated minhAi gateway.
 * HTTP 200 alone is never evidence that a verification SMS was accepted. */
export async function classifyOtpSmsResponse(response:Response|null):Promise<SmsDelivery>{
 if(!response)return "unconfirmed";
 if(!response.ok)return [400,401,403,404,422].includes(response.status)?"rejected":"unconfirmed";
 const data=await response.json().catch(()=>null);
 if(SmsCurrent.safeParse(data).success||SmsLegacy.safeParse(data).success)return "accepted";
 if(data && typeof data==="object" && data.error===true)return "rejected";
 return "unconfirmed";
}
