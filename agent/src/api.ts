import { createHash } from "node:crypto";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "./v104/request-proof.js";
import { getInstallationSigner, getReportedRuntimeVersion } from "./v104/signer-state.js";
import { isTrustedV104AgentRedirect } from "./v104/redirect-policy.js";
import { readFile } from "node:fs/promises";
import type {
  CapturedFrame,
  CaptureSessionResponse,
  ConfigResponse,
  EventSubmissionResponse,
  LocalMotionEvent,
  PairResponse,
} from "./types.js";
import { prepareEventFramesForUpload } from "./evidence-budget.js";

type JsonObject = Record<string, unknown>;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string | null,
  ) {
    super(message);
  }
}

function normalizeBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "");
}

/**
 * Domínio registrável, ignorando subdomínio.
 *
 * Usado para decidir se o cabeçalho Authorization pode acompanhar um
 * redirecionamento: monitoria.cam e www.monitoria.cam são a mesma
 * propriedade, um domínio de terceiro não é.
 */
function registrableDomain(host: string) {
  return host.toLowerCase().split(".").slice(-2).join(".");
}

const MAX_REDIRECTS = 3;

// Private preservation is a capability from the canonical authenticated API,
// never from a configurable HTTP/Preview origin.
export function privateCaptureApiOrigin(baseUrl: string): boolean {
  try {
    const u=new URL(baseUrl);
    return u.protocol==="https:" && ["monitoria.cam","www.monitoria.cam"].includes(u.hostname) &&
      !u.username && !u.password && !u.port && u.pathname==="/" && !u.search && !u.hash;
  } catch {return false;}
}

async function parseJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text) as JsonObject;
  } catch {
    return null;
  }
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  init: RequestInit,
  timeoutMs = 20_000,
  configValidator?: { accept: (response: Response) => T | undefined },
  privateCapture = false,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if(privateCapture && !privateCaptureApiOrigin(baseUrl))throw new ApiError("Origem de captura privada não autorizada.",0,"untrusted_api_origin");
    let target = `${normalizeBaseUrl(baseUrl)}${path}`;
    let headers: Record<string, string> = {
      Accept: "application/json",
      ...((init.headers as Record<string, string>) ?? {}),
    };

    let response: Response | null = null;

    /**
     * Redirecionamento seguido à mão.
     *
     * O `fetch` remove o cabeçalho Authorization ao seguir redirecionamento
     * entre origens diferentes — comportamento correto para um navegador e
     * desastroso aqui. Em produção, monitoria.cam responde 308 para
     * www.monitoria.cam: a requisição chegava sem token e o servidor
     * devolvia 401, que o Agent reportava como "token recusado". Horas de
     * diagnóstico por causa de uma barra de domínio.
     *
     * Só reenviamos a credencial quando o destino é HTTPS e pertence ao
     * mesmo domínio registrável.
     */
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const signer = getInstallationSigner();
      // Re-sign every hop: HTTP redirects alter the canonical target.
      // Never forward a signed proof to an unrelated origin.
      const requestHeaders = { ...headers };
      delete requestHeaders["x-monitoria-installation-proof"];
      if (signer && requestHeaders.Authorization) {
        const signed = signInstallationHttpRequest(
          signer,
          (init.method ?? "GET").toUpperCase(),
          target,
          init.body,
        );
        requestHeaders["x-monitoria-installation-proof"] =
          encodeInstallationProofHeader(signed);
      }
      response = await fetch(target, {
        ...init,
        signal: controller.signal,
        headers: requestHeaders,
        redirect: "manual",
      });

      if (![301, 302, 303, 307, 308].includes(response.status)) break;

      const location = response.headers.get("location");
      if (!location) break;

      const next = new URL(location, target);
      const previous = new URL(target);

      // The 1.0.4 Core must never send auth, pairing codes or evidence to an
      // unexpected subdomain. 1.0.3 still uses its frozen redirect behavior.
      if ((privateCapture || getReportedRuntimeVersion() !== null) &&
          !isTrustedV104AgentRedirect(previous, next)) {
        throw new ApiError("Redirecionamento da API não autorizado.", 0, "untrusted_api_redirect");
      }

      const mesmaPropriedade =
        next.protocol === "https:" &&
        registrableDomain(next.hostname) === registrableDomain(previous.hostname);

      if (!mesmaPropriedade && headers.Authorization) {
        const { Authorization: _removido, ...semCredencial } = headers;
        headers = semCredencial;
      }

      // 303 e 302 sobre POST viram GET, conforme o protocolo.
      if (response.status === 303 && init.method && init.method !== "GET") {
        const { body: _semCorpo, ...semBody } = init;
        init = { ...semBody, method: "GET" };
      }

      target = next.toString();
    }

    if (!response) {
      throw new ApiError("A API não respondeu.", 0, null);
    }

    if (configValidator && path === "/api/agent/config") {
      const validated = configValidator.accept(response);
      if (validated !== undefined) return validated;
    }
    const data = await parseJsonResponse(response);

    if (!response.ok) {
      const code =
        data && typeof data.error === "string"
          ? data.error
          : null;

      throw new ApiError(
        `A API retornou HTTP ${response.status}${
          code ? ` (${code})` : ""
        }.`,
        response.status,
        code,
      );
    }

    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function pairAgent(
  baseUrl: string,
  input: {
    code: string;
    agentName: string;
    platform: string;
    architecture: string;
    version: string;
    metadata?: JsonObject;
  },
) {
  return requestJson<PairResponse>(baseUrl, "/api/agent/pair", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
    // The old shared Core still reports 1.0.1 in service.ts. Only the
    // explicitly activated v104 entrypoint can supersede that immutable
    // legacy version when consuming a legitimate one-use pairing code.
    body: JSON.stringify({
      ...input,
      version: getReportedRuntimeVersion() ?? input.version,
    }),
  });
}

export type ConfigValidator = { current?: { scope: string; tag: string; snapshot: string } };

export async function fetchAgentConfig(
  baseUrl: string,
  token: string,
  cache?: ConfigValidator,
) {
  const scope = createHash("sha256").update(JSON.stringify([baseUrl,token])).digest("hex");
  const previous = cache?.current?.scope === scope ? cache.current : undefined;
  if (cache) delete cache.current;
  let tag: string | null = null;
  const result = await requestJson<ConfigResponse>(
    baseUrl, "/api/agent/config", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(cache ? { "X-Monitoria-Config-Validator": "1" } : {}),
        ...(previous ? { "If-None-Match": previous.tag } : {}),
      },
    }, 20_000, cache ? {
      accept(response) {
        tag = response.headers.get("etag");
        if (response.status !== 304) return undefined;
        const serverTime = response.headers.get("x-monitoria-server-time");
        if (!previous || tag !== previous.tag || !serverTime || !Number.isFinite(Date.parse(serverTime))) {
          throw new ApiError("Configuração sem validação.", 304, "invalid_config_validator");
        }
        return { ...JSON.parse(previous.snapshot), serverTime } as ConfigResponse;
      },
    } : undefined,
  );
  if (cache && tag && /^W\/"cfg1-[a-f0-9]{64}"$/.test(tag) && result?.ok && !result.discovery &&
      !result.rtmpSetup && !result.rtmpRevoke?.length && Array.isArray(result.cameras)) {
    cache.current = { scope, tag, snapshot: JSON.stringify(result) };
  }
  return result;
}

export async function reportRtmpSetup(baseUrl: string, token: string, body: JsonObject) {
  const api = new URL(baseUrl);
  if (api.protocol !== "https:" && api.hostname !== "127.0.0.1") throw new Error("insecure_api");
  return requestJson<{ ok: true; cameraId?: string }>(baseUrl, "/api/agent/rtmp-setup", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Cadastra no painel uma câmera física que o próprio Agent já validou.
 *
 * O endereço IP e a URL RTSP continuam exclusivamente na máquina da loja.
 * O servidor recebe somente um nome amigável e dados de fabricante/modelo,
 * suficientes para o usuário reconhecer a câmera e escolher o plano depois.
 */
export async function registerDiscoveredCamera(
  baseUrl: string,
  token: string,
  input: {
    suggestedName?: string | null;
    occupiedCameraIds?: string[];
    vendor?: string | null;
    model?: string | null;
  },
) {
  return requestJson<{
    ok: true;
    camera: { id: string; name: string };
  }>(baseUrl, "/api/agent/cameras/discovered", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(input),
  });
}

export async function sendHeartbeat(
  baseUrl: string,
  token: string,
  body: JsonObject,
) {
  return requestJson<{
    ok: true;
    agentId: string;
    serverTime: string;
  }>(baseUrl, "/api/agent/heartbeat", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(getReportedRuntimeVersion() ? { ...body, version: getReportedRuntimeVersion() } : body),
  });
}

export async function sendCameraStatus(
  baseUrl: string,
  token: string,
  cameraId: string,
  body: JsonObject,
) {
  return requestJson<{
    ok: true;
    cameraId: string;
    status: string;
    serverTime: string;
  }>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(cameraId)}/status`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    },
  );
}

export async function sendCameraHealth(
  baseUrl: string,
  token: string,
  cameraId: string,
  body: JsonObject,
) {
  return requestJson<{
    ok: true;
    ignored?: boolean;
    observationId?: string;
  }>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(cameraId)}/health`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    },
    30_000,
  );
}

export async function uploadSnapshot(
  baseUrl: string,
  token: string,
  cameraId: string,
  frame: CapturedFrame,
  streamLabel?: string,
) {
  const bytes = await readFile(frame.path);

  return requestJson<{
    ok: true;
    cameraId: string;
    assetId: string;
    capturedAt: string;
    expiresAt: string;
    byteSize: number;
    width: number | null;
    height: number | null;
  }>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(cameraId)}/snapshot`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "image/jpeg",
        "X-MonitorIA-Captured-At": frame.capturedAt,
        ...(frame.width
          ? { "X-MonitorIA-Width": String(frame.width) }
          : {}),
        ...(frame.height
          ? { "X-MonitorIA-Height": String(frame.height) }
          : {}),
        ...(streamLabel
          ? { "X-MonitorIA-Stream-Label": streamLabel }
          : {}),
      },
      body: bytes,
    },
    30_000,
  );
}

export async function startCaptureSession(
  baseUrl: string,
  token: string,
  cameraId: string,
  metadata: JsonObject,
) {
  return requestJson<CaptureSessionResponse>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(cameraId)}/session`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        action: "start",
        startedAt: new Date().toISOString(),
        // A 1.0.4 reutiliza a captura confiável da 1.0.3, mas precisa
        // identificar a versão efetiva em sessões/evidências, inclusive
        // antes do primeiro cadastro PoP durante a migração controlada.
        metadata: getReportedRuntimeVersion()
          ? { ...metadata, agentVersion: getReportedRuntimeVersion() }
          : metadata,
      }),
    },
  );
}

export async function closeCaptureSession(
  baseUrl: string,
  token: string,
  cameraId: string,
  sessionId: string,
  endedReason: string,
) {
  return requestJson<CaptureSessionResponse>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(cameraId)}/session`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        action: "end",
        sessionId,
        endedReason,
      }),
    },
  );
}

export async function submitCameraEvent(
  baseUrl: string,
  token: string,
  event: LocalMotionEvent,
  ffmpegPath: string,
) {
  const prepared = await prepareEventFramesForUpload(
    ffmpegPath,
    event,
  );
  const frames = prepared.frames;

  return requestJson<EventSubmissionResponse>(
    baseUrl,
    `/api/agent/cameras/${encodeURIComponent(event.cameraId)}/events`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        eventId: event.eventId,
        sessionId: event.sessionId,
        startedAt: event.startedAt,
        endedAt: event.endedAt,
        localMetrics: {
          ...event.localMetrics,
          ...prepared.diagnostics,
        },
        frames,
      }),
    },
    300_000,
  );
}


export async function uploadClipToSignedUrl(
  signedUrl: string,
  filePath: string,
) {
  const target = new URL(signedUrl);
  if (target.protocol !== "https:") {
    throw new Error("A URL assinada do clipe não usa HTTPS.");
  }

  const bytes = await readFile(filePath);
  const body = new FormData();
  body.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "video/mp4" }),
    "clip.mp4",
  );
  body.append("cacheControl", "3600");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300_000);

  try {
    const response = await fetch(target, {
      method: "PUT",
      headers: { "x-upsert": "true" },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(
        `Upload do clipe falhou com HTTP ${response.status}: ${detail}`,
      );
    }
  } finally {
    clearTimeout(timer);
  }

  return {
    byteSize: bytes.length,
    contentSha256: createHash("sha256")
      .update(bytes)
      .digest("hex"),
  };
}

export async function completeClipRequest(
  baseUrl: string,
  token: string,
  requestId: string,
  body: JsonObject,
) {
  return requestJson<{ ok: true }>(
    baseUrl,
    `/api/agent/clips/${encodeURIComponent(requestId)}/complete`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    },
    30_000,
  );
}

/**
 * Progresso parcial de uma busca de câmeras.
 *
 * Devolve false quando o servidor responde que o pedido não está mais ativo
 * — expirado ou cancelado pelo cliente. Quem chama usa isso para abandonar a
 * busca em vez de terminar um trabalho que ninguém está mais esperando.
 */
export async function reportDiscoveryProgress(
  baseUrl: string,
  token: string,
  input: {
    runId: string;
    step: "starting" | "scanning" | "testing" | "saving" | "done";
    percent: number;
    message?: string;
    found?: number;
  },
) {
  try {
    await requestJson<{ ok: true }>(
      baseUrl,
      "/api/agent/discovery/progress",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(input),
      },
      10_000,
    );

    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return false;
    throw error;
  }
}

/** Resultado final. É este envio que faz o servidor apagar a senha guardada. */
export async function completeDiscoveryRun(
  baseUrl: string,
  token: string,
  input: {
    runId: string;
    status: "completed" | "failed" | "deferred";
    found: number;
    connected: number;
    alreadyConnected: number;
    devices: JsonObject[];
    failure?: { code: string; message: string; detail?: string };
  },
) {
  return requestJson<{ ok: boolean }>(
    baseUrl,
    "/api/agent/discovery/complete",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(input),
    },
    20_000,
  );
}

/** Uses the existing signed HTTP client; no fiscal credential is shared. */
export async function fetchOrdinaryInferenceProfile(baseUrl: string, token: string, cameraId: string, knownRevision?: string, captureLease = false) {
  const query = new URLSearchParams({ cameraId });
  if (knownRevision) query.set("knownRevision", knownRevision);
  if (captureLease) query.set("captureLease", "1");
  return requestJson<
    { ok: true; unchanged: true; revision: string; privateCaptureLease?: unknown } |
    { ok: true; unchanged: false; revision: string; profile: Record<string, unknown>; privateCaptureLease?: unknown }
  >(baseUrl, "/api/agent/inference-profile?" + query.toString(), {
    method: "GET", headers: { Authorization: `Bearer ${token}` },
  }, 20_000, undefined, captureLease);
}
