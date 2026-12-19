import {handlePhase2dSynthetic} from "@/src/pdv-legal/phase2d-synthetic-http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=15;
export async function POST(request:Request){
 try{return await handlePhase2dSynthetic(request,process.env);}
 catch{return Response.json({code:"unavailable"},{status:503,headers:{"Cache-Control":"private, no-store"}});}
}
