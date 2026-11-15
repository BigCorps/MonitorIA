import type { CloudSystemKind } from "./contract";

/**
 * Persistência local mínima do pedido assistido: SOMENTE UUIDs (chave de
 * idempotência e id do pedido). Nenhuma resposta do formulário, nota,
 * marca ou dado de câmera é gravada no navegador.
 */
export type AssistedMode = "cloud_assisted" | "vms_assisted";

export type StoredIntent = { idempotencyKey: string; requestId: string | null };

type StoredSite = {
  v: 1;
  intents: Partial<Record<AssistedMode, StoredIntent>>;
  lastMode: AssistedMode | null;
};

export type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function storageKey(siteId: string) {
  return `monitoria.cloudAssisted.v1.${siteId}`;
}

/** Mesmo mapeamento do adaptador do backend: VMS vira vms_assisted. */
export function modeForSystemKind(kind: CloudSystemKind): AssistedMode {
  return kind === "vms" ? "vms_assisted" : "cloud_assisted";
}

function read(storage: KeyValueStorage | null, siteId: string): StoredSite {
  const empty: StoredSite = { v: 1, intents: {}, lastMode: null };
  if (!storage || !UUID.test(siteId)) return empty;
  try {
    const parsed = JSON.parse(storage.getItem(storageKey(siteId)) ?? "null") as StoredSite | null;
    if (!parsed || parsed.v !== 1 || typeof parsed.intents !== "object") return empty;
    const intents: StoredSite["intents"] = {};
    for (const mode of ["cloud_assisted", "vms_assisted"] as const) {
      const item = parsed.intents[mode];
      if (item && UUID.test(item.idempotencyKey)) {
        intents[mode] = {
          idempotencyKey: item.idempotencyKey,
          requestId: item.requestId && UUID.test(item.requestId) ? item.requestId : null,
        };
      }
    }
    const lastMode = parsed.lastMode && intents[parsed.lastMode] ? parsed.lastMode : null;
    return { v: 1, intents, lastMode };
  } catch {
    return empty;
  }
}

function write(storage: KeyValueStorage | null, siteId: string, value: StoredSite) {
  if (!storage || !UUID.test(siteId)) return;
  try {
    storage.setItem(storageKey(siteId), JSON.stringify(value));
  } catch {
    // Sem armazenamento: a chave vale enquanto a página estiver aberta.
  }
}

/** Uma chave estável por local + intenção. Retentativas reutilizam a mesma. */
export function ensureIntent(
  storage: KeyValueStorage | null,
  siteId: string,
  mode: AssistedMode,
  newUuid: () => string,
): StoredIntent {
  const site = read(storage, siteId);
  const existing = site.intents[mode];
  if (existing) {
    write(storage, siteId, { ...site, lastMode: mode });
    return existing;
  }
  const intent: StoredIntent = { idempotencyKey: newUuid(), requestId: null };
  write(storage, siteId, { ...site, intents: { ...site.intents, [mode]: intent }, lastMode: mode });
  return intent;
}

export function rememberRequest(
  storage: KeyValueStorage | null,
  siteId: string,
  mode: AssistedMode,
  requestId: string,
) {
  if (!UUID.test(requestId)) return;
  const site = read(storage, siteId);
  const intent = site.intents[mode];
  if (!intent) return;
  write(storage, siteId, {
    ...site,
    intents: { ...site.intents, [mode]: { ...intent, requestId } },
    lastMode: mode,
  });
}

/** Última intenção usada neste local, para retomar após recarregar a página. */
export function lastIntent(
  storage: KeyValueStorage | null,
  siteId: string,
): ({ mode: AssistedMode } & StoredIntent) | null {
  const site = read(storage, siteId);
  if (!site.lastMode) return null;
  const intent = site.intents[site.lastMode];
  return intent ? { mode: site.lastMode, ...intent } : null;
}

export const POLL_MIN_MS = 15_000;
export const POLL_READY_MS = 60_000;
export const POLL_MAX_MS = 120_000;

/** Intervalo mínimo de 15 s, recuo exponencial em erro, mais lento quando pronta. */
export function nextPollDelay(consecutiveFailures: number, ready: boolean): number {
  const base = ready ? POLL_READY_MS : POLL_MIN_MS;
  const failures = Math.max(0, Math.min(6, Math.trunc(consecutiveFailures)));
  return Math.min(POLL_MAX_MS, base * 2 ** failures);
}
