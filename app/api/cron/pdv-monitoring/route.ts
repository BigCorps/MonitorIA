import { NextRequest,NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { runCurrentPdvTemporalCycle } from "@/src/pdv-legal/temporal-runtime";
import { runCurrentPdvTemporalReconciliationCycle } from "@/src/pdv-legal/temporal-reconciliation-runtime";
import { runPdvMonitoringCycle } from "@/src/pdv-legal/live-worker";
import {snapshotPdvSaleAnalysis} from "@/src/pdv-legal/sale-clip-analysis-snapshot";
import {reconcilePdvSaleClipRequests} from "@/src/pdv-legal/sale-clip-reconciliation";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

export async function GET(request:NextRequest) {
  // O agendador deve enviar Authorization: Bearer CRON_SECRET.
  // Não aceitar parâmetro na URL nem acesso por cookie de dashboard.
  const secret=process.env.CRON_SECRET;
  const supplied=request.headers.get("authorization")??"";
  if(!secret||!supplied.startsWith("Bearer "))return new NextResponse(null,{status:401});
  const left=Buffer.from(supplied.slice(7)),right=Buffer.from(secret);
  if(left.length!==right.length||!timingSafeEqual(left,right))
    return new NextResponse(null,{status:401});
  if(process.env.PDV_LEGAL_CRON_ENABLED!=="true")
    return NextResponse.json({status:"off"},{headers:{"Cache-Control":"no-store"}});
  try{
    const result=await runPdvMonitoringCycle();
    // Android temporal pilot is OFF independently of the production fiscal flow.
    let temporalStatus="off", reconciliationStatus="off";
    if(process.env.PDV_TEMPORAL_API_ENABLED==='true'){
      const temporal=await runCurrentPdvTemporalCycle();
      const reconciliation=await runCurrentPdvTemporalReconciliationCycle();
      temporalStatus=temporal.status;
      reconciliationStatus=reconciliation.status;
    }
    const clips=await reconcilePdvSaleClipRequests();
    const receipts=await snapshotPdvSaleAnalysis();
    return NextResponse.json({status:result.status,temporalStatus,reconciliationStatus,receiptVideoAnalysisStatus:receipts.status,receiptClipReconciliationStatus:clips.status,receiptClipRequestsInserted:clips.inserted},
      {headers:{"Cache-Control":"no-store"}});
  }catch {
    // Não emitir credenciais, cupons ou o erro bruto do fornecedor nos logs.
    return NextResponse.json({status:"unavailable"},{status:503,
      headers:{"Cache-Control":"no-store"}});
  }
}
