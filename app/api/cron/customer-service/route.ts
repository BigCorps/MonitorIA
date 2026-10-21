import { NextResponse } from "next/server";
import { runCustomerService } from "@/src/customer-service/worker";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
export async function GET(request:Request){
 const secret=process.env.CRON_SECRET?.trim();
 if(!secret||secret.length<16||request.headers.get("authorization")!==`Bearer ${secret}`)return NextResponse.json({ok:false},{status:401});
 try{return NextResponse.json({ok:true,...await runCustomerService()},{headers:{"Cache-Control":"no-store"}});}
 catch{return NextResponse.json({ok:false,error:"customer_service_unavailable"},{status:503});}
}
