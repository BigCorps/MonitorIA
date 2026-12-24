import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { measured } from "@/src/lib/origin-meter-5a";
import { NextResponse,type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgentCamera } from "@/src/lib/agent-camera";
import { DirectEventSubmissionSchema } from "@/src/lib/event-ingestion-frame-contract";
import { DirectUploadError,directUploadEnabled,prepareDirectEvent,readBoundedDirectJson } from "@/src/lib/event-direct-upload";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const reply=(body:unknown,status:number)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(request:NextRequest,context:{params:Promise<{cameraId:string}>}){
  return measured(13,request,()=>handleMeasured(request,context));
}

async function handleMeasured(request:NextRequest,context:{params:Promise<{cameraId:string}>}){
 if(!directUploadEnabled())return reply({ok:false,error:"direct_upload_fallback"},409);
 const {cameraId}=await context.params;
 if(!z.string().uuid().safeParse(cameraId).success)return reply({ok:false,error:"invalid_camera_id"},400);
 const rejection={status:401 as 401|403};
 const auth=await authenticateAgentCamera(request,cameraId,rejection).catch(agentAuthFailure);
 if (auth instanceof Response) return auth;
 if(!auth)return reply({ok:false,error:"invalid_agent_camera"},rejection.status);
 try{
  const manifest=DirectEventSubmissionSchema.safeParse(await readBoundedDirectJson(request));
  if(!manifest.success)return reply({ok:false,error:"invalid_event_payload"},400);
  return reply({ok:true,...await prepareDirectEvent(auth,manifest.data)},200);
 }catch(error){
  return reply({ok:false,error:error instanceof DirectUploadError?error.code:"direct_upload_fallback"},error instanceof DirectUploadError?error.status:503);
 }
}
