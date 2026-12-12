import {NextResponse,type NextRequest} from "next/server";
import {timingSafeEqual} from "node:crypto";
import {runLegacyContextualCycle} from "@/src/pdv-legal/legacy-contextual-runtime";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=180;
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET,supplied=request.headers.get("authorization")??"";
 if(!secret||!supplied.startsWith("Bearer "))return new NextResponse(null,{status:401});
 const left=Buffer.from(supplied.slice(7)),right=Buffer.from(secret);
 if(left.length!==right.length||!timingSafeEqual(left,right))return new NextResponse(null,{status:401});
 if(process.env.PDV_LEGAL_CRON_ENABLED!=="true")return NextResponse.json({status:"off"},{headers:{"Cache-Control":"no-store"}});
 try{return NextResponse.json(await runLegacyContextualCycle(),{headers:{"Cache-Control":"no-store"}});}
 catch{return NextResponse.json({status:"unavailable"},{status:503,headers:{"Cache-Control":"no-store"}});}
}
