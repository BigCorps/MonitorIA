import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RoutineCronMode = "auto" | "evaluate" | "full";

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(
    secret &&
      secret.length >= 16 &&
      request.headers.get("authorization") === `Bearer ${secret}`,
  );
}

function boundedInteger(
  value: string | null | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(minimum, Math.min(maximum, Math.floor(parsed)))
    : fallback;
}

function dateOnly(value: string | null) {
  if (!value) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function cronMode(value: string | null): RoutineCronMode {
  if (value === "full") return "full";
  if (value === "evaluate") return "evaluate";
  return "auto";
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401 },
    );
  }

  const url = new URL(request.url);
  const mode = cronMode(url.searchParams.get("mode"));
  const limit = boundedInteger(
    url.searchParams.get("limit") ?? process.env.ROUTINE_CRON_BATCH_SIZE,
    100,
    1,
    500,
  );
  const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 100000);
  const fullBatch = boundedInteger(
    process.env.ROUTINE_FULL_BATCH_SIZE,
    20,
    1,
    100,
  );
  const referenceDate = dateOnly(url.searchParams.get("date"));
  const observedAt = new Date().toISOString();
  const supabase = createAdminClient();

  if (mode === "full") {
    const refresh = await supabase.rpc("refresh_all_routine_intelligence_v2", {
      p_reference_date: referenceDate,
      p_limit: limit,
      p_offset: offset,
    });

    if (refresh.error) {
      console.error("Falha no cron completo de rotinas:", refresh.error.message);
      return NextResponse.json(
        { ok: false, error: "routine_refresh_failed", mode },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        mode,
        result: refresh.data,
        batch: { limit, offset, referenceDate },
        executedAt: observedAt,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  let bootstrap: unknown = null;

  if (mode === "auto") {
    // Each camera is a separate DB statement/transaction. One timeout cannot
    // roll back other cameras, or pin the same oldest batch forever.
    const pending = await supabase.rpc("list_pending_routine_refresh_v3", {p_limit:Math.min(fullBatch,30)});
    if(pending.error){
      console.error("routine_pending_list_failed",pending.error.code);
    }else{
      const work=Array.isArray(pending.data)?pending.data as Array<{camera_id:string;organization_id:string;reference_date:string}>:[];
      let processed=0,failed=0;
      for(let i=0;i<work.length;i+=2){
        // Leave time for the independent deviation evaluation.
        if(Date.now()-Date.parse(observedAt)>150_000)break;
        await Promise.all(work.slice(i,i+2).map(async camera=>{
          let errorCode:string|null=null;
          try{
            const result=await supabase.rpc("refresh_camera_routine_intelligence_v2",{
              p_camera_id:camera.camera_id,p_reference_date:camera.reference_date,p_observed_at:observedAt,
            });
            if(result.error||result.data?.ok!==true)errorCode=result.error?.code??"routine_refresh_failed";
          }catch{errorCode="routine_transport_failed";}
          if(!errorCode){processed++;return;}
          failed++;
          // The failed transaction has rolled back; persist only the attempt
          // in a separate call so it yields to other pending cameras.
          console.warn("routine_camera_refresh_failed",{cameraId:camera.camera_id,code:errorCode});
          try{
            const audit=await supabase.from("routine_refresh_runs").insert({
              organization_id:camera.organization_id,camera_id:camera.camera_id,
              reference_date:camera.reference_date,status:"failed",error_code:errorCode,
              completed_at:new Date().toISOString(),metadata:{method:"isolated_cron_v3"},
            });
            if(audit.error)console.warn("routine_failure_audit_failed",{code:audit.error.code});
          }catch{console.warn("routine_failure_audit_failed");}
        }));
      }
      bootstrap={mode:"isolated_daily_v3",selected:work.length,processed,failed,deferred:work.length-processed-failed};
    }
  }

  const evaluation = await supabase.rpc("evaluate_all_routine_deviations_v2", {
    p_observed_at: observedAt,
    p_limit: limit,
    p_offset: offset,
  });

  if (evaluation.error) {
    console.error(`Falha no cron de rotinas (${mode}):`, evaluation.error.message);
    return NextResponse.json(
      { ok: false, error: "routine_evaluation_failed", mode },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      mode,
      bootstrap,
      result: evaluation.data,
      batch: { limit, offset, fullBatch },
      executedAt: observedAt,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
