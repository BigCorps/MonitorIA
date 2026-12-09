/**
 * Apenas gerenciamento de tokens em memória POR conexão/organização.
 * NÃO implementa POST /token: payload/body/clientid dependem do Swagger homologado.
 * Não compartilha tokens entre organizações nem persiste JWTs em banco.
 */
export type TokenGrant = Readonly<{ accessToken: string; expiresIn: number }>;
export type TokenSource = () => Promise<TokenGrant>;
export type PdvTokenLease = Readonly<{
  get(): Promise<string>;
  invalidateIfUsed(token: string): void;
}>;

export function createPdvTokenLease(source: TokenSource, clock: () => number = Date.now): PdvTokenLease {
  return createPdvTokenCache(clock)(source);
}

/** A warm worker can bind this cache to a fresh batch's lease/budget callback. */
export function createPdvTokenCache(clock: () => number = Date.now): (source: TokenSource) => PdvTokenLease {
  let value: string | null = null;
  let expiresAt = 0;
  let pending: Promise<string> | null = null;
  const margin = 5 * 60 * 1000;

  function acquire(source: TokenSource): Promise<string> {
    if (pending) return pending;
    const task = (async () => {
      const grant = await source();
      if (!grant || typeof grant.accessToken !== "string" ||
          grant.accessToken.length < 3 || grant.accessToken.length > 8192 ||
          /[\r\n]/.test(grant.accessToken) ||
          !Number.isFinite(grant.expiresIn) ||
          grant.expiresIn <= 60 || grant.expiresIn > 86400) {
        throw new Error("pdv_token_response_invalid");
      }
      value = grant.accessToken;
      expiresAt = clock() + grant.expiresIn * 1000 - Math.min(margin, grant.expiresIn * 100);
      return value;
    })();
    pending = task;
    void task.finally(() => {
      if (pending === task) pending = null;
    }).catch(() => undefined);
    return task;
  }
  return source => ({
    get() {
      return value !== null && expiresAt > clock() ? Promise.resolve(value) : acquire(source);
    },
    invalidateIfUsed(token) {
      // 401 de um request antigo não pode destruir um token novo obtido em paralelo.
      if (value === token) { value = null; expiresAt = 0; }
    },
  });
}

/**
 * Única repetição permitida após 401. O cliente GET externo continua responsável
 * por timeout, allowlist, limitador global e tratamento de 429/5xx.
 */
export async function withPdvToken<T>(
  lease: PdvTokenLease,
  read: (token: string) => Promise<T>,
): Promise<T> {
  const first = await lease.get();
  try {
    return await read(first);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "pdv_token_expired") throw error;
    lease.invalidateIfUsed(first);
    const renewed = await lease.get();
    try {
      return await read(renewed);
    } catch (retryError) {
      if (retryError instanceof Error && retryError.message === "pdv_token_expired") lease.invalidateIfUsed(renewed);
      throw retryError;
    }
  }
}
