import {NextResponse,type NextRequest} from "next/server";
import {timingSafeEqual} from "node:crypto";
import {recoverLocalPdvEvidence} from "@/src/pdv-legal/local-clip-evidence-recovery";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;
/** Independent recovery budget: a slow fiscal import or AI call must not
 * starve already-uploaded local MP4s. The existing per-clip CAS and durable
 * upload reservations fence overlapping invocations. No direct AI call. */
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET,supplied=request.headers.get("authorization")??"";
 if(!secret||!supplied.startsWith("Bearer "))return new NextResponse(null,{status:401});
 const left=Buffer.from(supplied.slice(7)),right=Buffer.from(secret);
 if(left.length!==right.length||!timingSafeEqual(left,right))return new NextResponse(null,{status:401});
 if(process.env.PDV_LEGAL_CRON_ENABLED!=="true")return NextResponse.json({status:"off"},{headers:{"Cache-Control":"no-store"}});
 try{
  const result=await recoverLocalPdvEvidence();
  return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}});
 }catch{return NextResponse.json({status:"unavailable"},{status:503,headers:{"Cache-Control":"no-store"}});}
}
