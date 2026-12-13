import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { processMonitoriaEventCore } from "@/src/lib/event-processor-v2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function boundedEnv(name: string, fallback: number, maximum: number) {
  const parsed = Number(process.env[name] ?? "");
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.min(maximum, Math.floor(parsed)));
}

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(
    secret &&
      secret.length >= 16 &&
      request.headers.get("authorization") === `Bearer ${secret}`,
  );
}

/**
 * Recovery é independente de estado em memória.
 *
 * O caminho normal é ACK -> `after()` -> processador durável. Este cron pega
 * recibos cujo disparo foi interrompido ou cuja lease expirou. Timeout/redeploy
 * vira atraso observável, nunca perda permanente.
 */
export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const now = new Date();
  const batchSize = boundedEnv("MONITORIA_RECOVERY_BATCH", 10, 32);
  const configuredConcurrency = boundedEnv("MONITORIA_RECOVERY_CONCURRENCY", 2, 4);
  const stale = new Date(now.getTime() - 2 * 60_000).toISOString();

  // Vercel pode executar cron de minutos distintos em paralelo. Uma lease
  // distribuida e cercada por UUID limita o trabalho total, mesmo com multiplas
  // instancias e deploys. Falha no banco: recusar, nunca iniciar mais trabalho.
  const leaseId = randomUUID();
  const lease = await supabase.rpc("acquire_monitoria_cron_lease", {
    p_name: "event-recovery",
    p_lease_id: leaseId,
    p_ttl_seconds: 360,
  });
  if (lease.error) {
    console.error("Falha ao reservar recovery distribuido:", lease.error.code ?? "database_unavailable");
    return NextResponse.json({ ok: false, error: "recovery_lease_unavailable" }, { status: 503 });
  }
  if (lease.data !== true) {
    return NextResponse.json({ ok: true, skipped: "another_recovery_running" }, {
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
  if (process.env.MONITORIA_INFERENCE_HYBRID_SWEEP === "1") {
    const {error} = await supabase.rpc("inference_hybrid_sweep");
    if (error) console.error("inference_hybrid_sweep_failed",error.code ?? "database_unavailable");
  }
  // Cada lote escolhe primeiro o evento mais antigo de cada organizacao:
  // o backlog de uma empresa nunca deve monopolizar o primeiro lote.
  const { data: rows, error } = await supabase.rpc("select_monitoria_recovery_candidates", {
    p_stale_before: stale,
    p_limit: batchSize,
  });

  if (error) {
    console.error("Falha ao localizar ingestões para recovery:", error.code ?? "query_failed");
    return NextResponse.json({ ok: false, error: "recovery_query_failed" }, { status: 503 });
  }

  const candidates = rows ?? [];
  let completed = 0;
  let skipped = 0;
  const failures: Array<{ id: string; error: string }> = [];
  let cursor = 0;
  const concurrency = Math.min(configuredConcurrency, Math.max(1, candidates.length));

  async function worker() {
    // One event can spend 270s in inference. Leave time for DB finalization;
    // unstarted receipts remain durable for the next cron invocation.
    while (cursor < candidates.length && Date.now() - now.getTime() < 15_000) {
      const index = cursor++;
      const row = candidates[index];
      if (!row) continue;
      try {
        const result = await processMonitoriaEventCore(String(row.id), "recovery");
        if (result && "skipped" in result && result.skipped) skipped += 1;
        else completed += 1;
      } catch (processError) {
        const message = processError instanceof Error ? processError.message : String(processError);
        failures.push({ id: String(row.id), error: message.slice(0, 300) });
        console.error(`Recovery falhou para ${row.id}:`, processError);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (now.getUTCMinutes() < 2) {
    const boundary = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
    const [healthRollup, processingRollup] = await Promise.all([
      supabase.rpc("rollup_monitoria_agent_health_v2", { p_before: boundary }),
      supabase.rpc("rollup_monitoria_processing_v2", { p_before: boundary }),
    ]);
    if (healthRollup.error) console.error("Falha no rollup de health:", healthRollup.error.message);
    if (processingRollup.error) console.error("Falha no rollup de processamento:", processingRollup.error.message);
  }

  const { count: backlogCount } = await supabase
    .from("event_ingestions")
    .select("id", { count: "exact", head: true })
    .in("status", ["queued", "processing", "retry"]);
  const { data: oldestBacklog } = await supabase
    .from("event_ingestions")
    .select("created_at")
    .in("status", ["queued", "processing", "retry"])
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  return NextResponse.json({
    ok: true,
    candidates: candidates.length,
    batchSize,
    concurrency,
    backlogCount: backlogCount ?? 0,
    backlogAgeSeconds: oldestBacklog?.created_at
      ? Math.max(0, Math.round((Date.now() - Date.parse(String(oldestBacklog.created_at))) / 1000))
      : 0,
    completed,
    skipped,
    failures,
    executedAt: now.toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
  } finally {
    // Release com fencing: uma execucao antiga nao solta a lease de outra.
    try {
      const { error } = await supabase.rpc("release_monitoria_cron_lease", {
        p_name: "event-recovery",
        p_lease_id: leaseId,
      });
      if (error) console.error("Falha ao liberar lease de recovery:", error.code ?? "db_unavailable");
    } catch {
      // A expiracao server-side permite recuperar a lease sem intervencao humana.
      console.error("Release de recovery indisponivel; TTL restaurara a capacidade.");
    }
  }
}
