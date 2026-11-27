import {NextResponse,type NextRequest} from "next/server";
import {runDailyReportCycle} from "@/src/daily-reports/worker";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const respond=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET?.trim();
 if(!secret||secret.length<16||request.headers.get("authorization")!==`Bearer ${secret}`)return respond({ok:false,error:"unauthorized"},401);
 if(process.env.MONITORIA_DAILY_REPORTS_ENABLED!=="true")return respond({ok:true,status:"off"});
 try{await runDailyReportCycle();return respond({ok:true,status:"processed"});}
 catch{console.warn("daily_report_cycle_unavailable");return respond({ok:false,error:"report_worker_unavailable"},503);}
}
