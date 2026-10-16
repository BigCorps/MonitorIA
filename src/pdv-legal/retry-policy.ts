export type PdvReadFailure =
  | "pdv_token_expired" | "pdv_rate_limited" | "pdv_provider_unavailable" | "pdv_read_failed";

/**
 * Escolhe RETENTATIVA, não a executa. Worker durável deverá reprogramar o job
 * e adquirir nova reserva distribuída para CADA GET, inclusive retentativas.
 */
export function pdvReadRetryDecision(input: Readonly<{
  failure: PdvReadFailure;
  attempt: number;
}>): { action: "retry"; delayMs: number } | { action: "stop" } {
  if (!Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 100)
    return { action: "stop" };
  if (input.failure !== "pdv_rate_limited" &&
      input.failure !== "pdv_provider_unavailable") return { action: "stop" };
  if (input.attempt >= 4) return { action: "stop" };
  const initial = input.failure === "pdv_rate_limited" ? 4000 : 6000;
  return { action: "retry", delayMs: Math.min(60000, initial * 2 ** (input.attempt - 1)) };
}
