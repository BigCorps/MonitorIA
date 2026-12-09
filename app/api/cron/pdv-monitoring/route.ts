import { NextRequest,NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { runCurrentPdvTemporalCycle } from "@/src/pdv-legal/temporal-runtime";
import { runCurrentPdvTemporalReconciliationCycle } from "@/src/pdv-legal/temporal-reconciliation-runtime";
import { runPdvMonitoringCycle } from "@/src/pdv-legal/live-worker";
import {runPdvCounterReviewCycle} from "@/src/pdv-legal/counter-review-runtime";
import {snapshotPdvSaleAnalysis} from "@/src/pdv-legal/sale-clip-analysis-snapshot";
import {reconcilePdvSaleClipRequests} from "@/src/pdv-legal/sale-clip-reconciliation";
import {recoverLocalPdvEvidence} from "@/src/pdv-legal/local-clip-evidence-recovery";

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
  // Independent health check, before any slow provider request. Failure of
  // the alert path must never stop fiscal import or evidence processing.
  try {
    const health=await createAdminClient().rpc("refresh_pdv_sync_health_v1");
    if(health.error) console.warn("pdv_sync_health_check_failed");
  } catch { console.warn("pdv_sync_health_check_failed"); }
  if(process.env.PDV_LEGAL_CRON_ENABLED!=="true")
    return NextResponse.json({status:"off"},{headers:{"Cache-Control":"no-store"}});
  try{
    const result=await runPdvMonitoringCycle();
    // Reconcile media before running the visual worker so newly restored sequences
    // are admitted to the existing fiscal analysis queue immediately.
    const clips=await reconcilePdvSaleClipRequests();
    // Android temporal pilot is OFF independently of the production fiscal flow.
    let temporalStatus="off", reconciliationStatus="off";
    if(process.env.PDV_TEMPORAL_API_ENABLED==='true'){
      const temporal=await runCurrentPdvTemporalCycle();
      const reconciliation=await runCurrentPdvTemporalReconciliationCycle();
      temporalStatus=temporal.status;
      reconciliationStatus=reconciliation.status;
    }
    const receipts=await snapshotPdvSaleAnalysis();
    const counterReview=await runPdvCounterReviewCycle().catch(()=>({status:"unavailable"}));
    // Run only after the fresh fiscal/temporal jobs; never let a decode block them.
    const localRecovery=await recoverLocalPdvEvidence().catch(()=>({status:"unavailable"}));
    return NextResponse.json({status:result.status,salesStored:result.salesStored,temporalStatus,reconciliationStatus,counterReviewStatus:counterReview.status,receiptVideoAnalysisStatus:receipts.status,receiptClipReconciliationStatus:clips.status,receiptClipRequestsInserted:clips.inserted,localRecoveryStatus:localRecovery.status},
      {headers:{"Cache-Control":"no-store"}});
  }catch {
    // Não emitir credenciais, cupons ou o erro bruto do fornecedor nos logs.
    return NextResponse.json({status:"unavailable"},{status:503,
      headers:{"Cache-Control":"no-store"}});
  }
}
