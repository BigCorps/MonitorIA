import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePushActor } from "@/src/avisos/push-auth";
import { phoneEnrollmentAvailable,phoneConsents,startPhoneEnrollment,verifyPhoneEnrollment,revokePhoneChannel } from "@/src/avisos/phone-enrollment";
import { PushAccessError } from "@/src/avisos/push-server";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const Channel=z.enum(["sms","whatsapp"]);
const Body=z.discriminatedUnion("action",[
 z.object({action:z.literal("start"),phone:z.string().min(11).max(32),channels:z.array(Channel).min(1).max(2)
  .refine(x=>new Set(x).size===x.length)}).strict(),
 z.object({action:z.literal("verify"),challengeId:z.string().uuid(),code:z.string().regex(/^\d{6}$/)}).strict(),
 z.object({action:z.literal("revoke"),channel:Channel}).strict(),
]);
const reply=(body:Record<string,unknown>,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const safeError=(error:unknown)=>{
 if(error instanceof PushAccessError)return reply({ok:false,error:"authentication_required"},error.status);
 return reply({ok:false,error:"temporarily_unavailable"},503);
};
export async function GET(){
 try{
  const actor=await requirePushActor();
  const active=await phoneConsents(actor.organizationId,actor.userId);
  return reply({ok:true,available:phoneEnrollmentAvailable(),active});
 }catch(error){return safeError(error);}
}
export async function POST(request:Request){
 if(request.headers.get("origin")!==new URL(request.url).origin)return reply({ok:false,error:"same_origin_required"},403);
 if(Number(request.headers.get("content-length")||0)>512)return reply({ok:false,error:"invalid_request"},400);
 try{
  const actor=await requirePushActor(request);
  const input=Body.safeParse(await request.json().catch(()=>null));
  if(!input.success)return reply({ok:false,error:"invalid_request"},400);
  const data=input.data;
  if(data.action==="start"){
   if(!phoneEnrollmentAvailable())return reply({ok:false,error:"temporarily_unavailable"},503);
   try{
    const result=await startPhoneEnrollment(actor.organizationId,actor.userId,data.phone,data.channels);
    return reply({ok:true,challengeId:result.challengeId,delivery:result.delivery});
   }catch(error){
    if(error instanceof Error && error.message==="rate_limited")return reply({ok:false,error:"rate_limited"},429);
    if(error instanceof Error && error.message==="phone_invalid")return reply({ok:false,error:"phone_invalid"},400);
    if(error instanceof Error && error.message==="phone_already_registered")return reply({ok:false,error:"phone_already_registered"},409);
    if(error instanceof Error && error.message==="phone_already_authorized")return reply({ok:false,error:"phone_already_authorized"},409);
    return reply({ok:false,error:"temporarily_unavailable"},503);
   }
  }
  if(data.action==="verify"){
   try{
    await verifyPhoneEnrollment(actor.organizationId,actor.userId,data.challengeId,data.code);
    return reply({ok:true});
   }catch(error){
    if(error instanceof Error && error.message==="otp_invalid")return reply({ok:false,error:"otp_invalid"},400);
    return reply({ok:false,error:"temporarily_unavailable"},503);
   }
  }
  await revokePhoneChannel(actor.organizationId,actor.userId,data.channel);
  return reply({ok:true});
 }catch(error){return safeError(error);}
}
