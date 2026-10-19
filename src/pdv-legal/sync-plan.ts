/**
 * Planejamento determinístico de consultas. NÃO cria cron, nem faz I/O.
 * O atraso observado na Dreams Food foi de até 90s (amostra inicial), não SLA.
 */
const DAY_MS = 86_400_000;
const MAX_WINDOW_MS = 9 * DAY_MS; // estritamente inferior ao limite observado de 10 dias
const MAX_WINDOWS = 100;

function epoch(value: string): number {
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) throw new Error("pdv_sync_timezone_required");
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error("pdv_sync_date_invalid");
  return time;
}

export type SyncWindow = Readonly<{
  from: string;
  to: string;
  /** Marca a janela como eventual: consultar novamente para capturar cancelamentos tardios. */
  recheck: boolean;
}>;

export type PdvSyncPlanInput = Readonly<{
  nowIso: string;
  /** Última consulta concluída com persistência confirmada, nunca o último pedido iniciado. */
  lastSuccessfulAtIso: string | null;
  /** Início explicitamente autorizado para o primeiro carregamento. */
  initialSinceIso: string;
  /** Inclui cancelamentos/estornos tardios na janela repetida. */
  overlapHours?: number;
  /** Espera após fechamento do caixa antes de considerar a venda observável no cloud. */
  cloudLagSeconds?: number;
}>;

export function planPdvSync(input: PdvSyncPlanInput): SyncWindow[] {
  const now = epoch(input.nowIso);
  const initial = epoch(input.initialSinceIso);
  const last = input.lastSuccessfulAtIso ? epoch(input.lastSuccessfulAtIso) : null;
  const overlapHours = input.overlapHours ?? 24;
  const cloudLagSeconds = input.cloudLagSeconds ?? 180;
  if (!Number.isInteger(overlapHours) || overlapHours < 1 || overlapHours > 240 ||
      !Number.isInteger(cloudLagSeconds) || cloudLagSeconds < 90 || cloudLagSeconds > 3600 ||
      initial > now || (last !== null && (last < initial || last > now))) {
    throw new Error("pdv_sync_window_invalid");
  }
  const until = now - cloudLagSeconds * 1000;
  const since = last === null
    ? initial
    : Math.max(initial, last - overlapHours * 3_600_000);
  if (since >= until) return [];

  const windows: SyncWindow[] = [];
  for (let cursor = since; cursor < until;) {
    if (windows.length >= MAX_WINDOWS) throw new Error("pdv_sync_backfill_requires_batches");
    const end = Math.min(cursor + MAX_WINDOW_MS, until);
    windows.push({
      from: new Date(cursor).toISOString(),
      to: new Date(end).toISOString(),
      recheck: last !== null && cursor < last,
    });
    cursor = end;
  }
  return windows;
}

/** Protege a persistência contra duplicação entre filiais e terminais. */
export function pdvSaleIdempotencyKey(input: {
  organizationId: string; branchId: string; terminalId: string; saleId: string;
}): string {
  const values = [input.organizationId, input.branchId, input.terminalId, input.saleId];
  if (values.some(v => !v.trim() || v.length > 120 || /[\r\n]/.test(v)))
    throw new Error("pdv_sync_key_invalid");
  return values.map(encodeURIComponent).join(":");
}

/**
 * Confirmar status e detalhes de cupom ANTES de guardar lastSuccessfulAt.
 * Resposta parcial, página faltante, rate-limit ou 401 deixam checkpoint intacto.
 */
export function mayAdvanceCheckpoint(input: Readonly<{
  pagesComplete: boolean; allDetailsComplete: boolean; allWritesCommitted: boolean;
}>): boolean {
  return input.pagesComplete && input.allDetailsComplete && input.allWritesCommitted;
}
