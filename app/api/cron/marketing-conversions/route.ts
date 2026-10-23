import {NextResponse,type NextRequest} from "next/server";
import {marketingIntegrationStatus,processMarketingSync} from "@/src/lib/marketing-conversion-sync";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET?.trim();
 if(!secret || secret.length<16 || request.headers.get("authorization")!=="Bearer "+secret)
  return NextResponse.json({ok:false,error:"unauthorized"},{status:401});
 if(process.env.VERCEL_ENV!=="production")
  return NextResponse.json({ok:true,preview:true,status:marketingIntegrationStatus()});
 try{
  const result=await processMarketingSync();
  return NextResponse.json({ok:true,...result},{headers:{"Cache-Control":"no-store"}});
 }catch(error){
  console.error("marketing_sync_cron_error",error instanceof Error?error.message:"unknown");
  return NextResponse.json({ok:false,error:"sync_failed"},{status:500});
 }
}
