import "server-only";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { classifyOtpSmsResponse } from "./otp-sms-response";

export type AvisoPhoneChannel="sms"|"whatsapp";
const e164=/^55[1-9][0-9]{9,10}$/;
export function normalizedPhone(value:string):string {
 const input=value.replace(/\D/g,"");
 const number=/^[1-9][0-9]{9,10}$/.test(input) ? "55"+input : input;
 if(!e164.test(number))throw Error("phone_invalid");
 return number;
}
function otpKey() {
 const value=process.env.MONITORIA_AVISOS_OTP_SECRET;
 if(!value || value.length<48)throw Error("otp_unavailable");
 return value;
}
function digest(id:string,code:string):string {
 return createHmac("sha256",otpKey()).update("avisos-otp-v1:"+id+":"+code).digest("hex");
}
function isAllowed() {
 return process.env.MONITORIA_AVISOS_PHONE_ENROLLMENT_ENABLED==="true" &&
 Boolean(process.env.APIBRASIL_API_TOKEN && process.env.MONITORIA_AVISOS_OTP_SECRET?.length &&
 process.env.SUPABASE_SERVICE_ROLE_KEY);
}
export function phoneEnrollmentAvailable(){return isAllowed();}
export async function phoneConsents(orgId:string,userId:string) {
 const admin=createAdminClient();
 const {data,error}=await admin.from("aviso_recipient_consents")
  .select("channel,phone_e164,phone_verified_at")
  .eq("organization_id",orgId).eq("user_id",userId)
  .is("revoked_at",null).in("channel",["sms","whatsapp"]);
 if(error)throw Error("consent_unavailable");
 return (data??[]).map(row=>({channel:row.channel,phone:"••••"+String(row.phone_e164).slice(-4),
  verifiedAt:row.phone_verified_at}));
}
export async function startPhoneEnrollment(orgId:string,userId:string,phone:string,channels:AvisoPhoneChannel[]) {
 if(!isAllowed())throw Error("otp_unavailable");
 const number=normalizedPhone(phone),id=randomUUID(),code=String(randomInt(100000,1000000));
 const admin=createAdminClient();
 // One login has one confirmed phone, even across organizations/channels.
 // The database trigger is the final concurrency-safe authority.
 const {data:existing,error:readError}=await admin.from("aviso_recipient_consents")
  .select("organization_id,channel,phone_e164").eq("user_id",userId)
  .is("revoked_at",null).in("channel",["sms","whatsapp"]);
 if(readError)throw Error("otp_unavailable");
 if((existing??[]).some(row=>row.phone_e164!==number))throw Error("phone_already_registered");
 if(channels.every(channel=>(existing??[]).some(row=>row.organization_id===orgId && row.channel===channel && row.phone_e164===number)))
  throw Error("phone_already_authorized");
 const {data,error}=await admin.rpc("aviso_phone_begin",{
  p_id:id,p_org:orgId,p_user:userId,p_phone:number,p_channels:channels,p_digest:digest(id,code)
 });
 if(error||data!==true){
  if(error?.message?.includes("aviso_phone_rate_limited"))throw Error("rate_limited");
  throw Error("otp_unavailable");
 }
 const token=process.env.APIBRASIL_API_TOKEN!;
 // Commit the single-use challenge and rate limit BEFORE contacting the provider.
 // Do not retry after an ambiguous acknowledgement.
 const response=await fetch("https://gateway.apibrasil.io/api/v2/sms/send/credits",{
  method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
  body:JSON.stringify({number,message:"MonitorIA: seu codigo para confirmar avisos e "+code+". Valido por 10 minutos. Nao compartilhe.",homolog:false}),
  cache:"no-store",signal:AbortSignal.timeout(12000),
 }).catch(()=>null);
 const delivery=await classifyOtpSmsResponse(response);
 // Log only coarse HTTP / provider-ack category. No code, phone, body, provider
 // receipt, organization, or user data may be logged or returned.
 console.info("avisos_phone_otp_provider_ack",{
  delivery,
  httpStatus:response?.status??0,
 });
 // A network timeout can mean the SMS was delivered. Never auto retry it.
 return {challengeId:id,delivery};
}
export async function verifyPhoneEnrollment(orgId:string,userId:string,challengeId:string,code:string) {
 if(!isAllowed())throw Error("otp_unavailable");
 if(!/^\d{6}$/.test(code) || !/^[0-9a-f-]{36}$/i.test(challengeId))throw Error("otp_invalid");
 const admin=createAdminClient();
 const {data,error}=await admin.rpc("aviso_phone_verify",{
  p_id:challengeId,p_org:orgId,p_user:userId,p_digest:digest(challengeId,code)
 });
 if(error)throw Error("otp_unavailable");
 if(data!==true)throw Error("otp_invalid");
 return true;
}
export async function revokePhoneChannel(orgId:string,userId:string,channel:AvisoPhoneChannel) {
 const admin=createAdminClient();
 const {data,error}=await admin.rpc("aviso_phone_revoke",{p_org:orgId,p_user:userId,p_channel:channel});
 if(error||data!==true)throw Error("consent_unavailable");
}
