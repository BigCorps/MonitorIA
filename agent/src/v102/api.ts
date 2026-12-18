import { prepareEventFramesForUpload } from "../evidence-budget.js";
import {directEventPilotScope,tryDirectEventPilot} from "./direct-event-pilot.js";
import { encodeInstallationProofHeader, signInstallationHttpRequest, type InstallationSigner } from "../v104/request-proof.js";
import { getInstallationSigner, getReportedRuntimeVersion } from "../v104/signer-state.js";
import { isTrustedV104AgentRedirect } from "../v104/redirect-policy.js";
import { ApiError } from "../api.js";
import type { EventSubmissionResponse, LocalMotionEvent } from "../types.js";

const MAX_REDIRECTS = 3;

/**
 * Origem canônica da API do MonitorIA.
 *
 * A produção redireciona www.monitoria.cam para monitoria.cam. Normalizar
 * aqui evita um salto em cada requisição da 1.0.2 e, principalmente, impede
 * que novos workers usem fetch direto com uma origem antiga gravada no
 * agent.json.
 */
export function normalizeAgentApiBaseUrl(value: string) {
  const normalized = value.trim().replace(/\/+$/, "");

  try {
    const parsed = new URL(normalized);
    if (
      parsed.protocol === "https:" &&
      (parsed.hostname.toLowerCase() === "monitoria.cam" ||
        parsed.hostname.toLowerCase() === "www.monitoria.cam")
    ) {
      return "https://monitoria.cam";
    }
  } catch {
    // A validação definitiva continua sendo feita pelo fetch.
  }

  return normalized;
}

function registrableDomain(host: string) {
  return host.toLowerCase().split(".").slice(-2).join(".");
}

async function parseJson(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Transporte autenticado comum da 1.0.2.
 *
 * Todas as chamadas novas do runtime devem passar por aqui. Redirecionamentos
 * do mesmo domínio registrável preservam Authorization; redirecionamentos
 * para terceiros removem a credencial antes do próximo salto.
 */
export async function requestAgentJsonV102<T>(
  baseUrl: string,
  token: string,
  pathName: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
  signerOverride?: InstallationSigner,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let target = `${normalizeAgentApiBaseUrl(baseUrl)}${pathName}`;
  let requestInit = { ...init };
  let headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...((init.headers as Record<string, string>) ?? {}),
  };

  try {
    let response: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const signer = signerOverride ?? getInstallationSigner();
      // Re-sign every hop: HTTP redirects alter the canonical target.
      // Never forward a signed proof to an unrelated origin.
      const requestHeaders = { ...headers };
      delete requestHeaders["x-monitoria-installation-proof"];
      if (signer && requestHeaders.Authorization) {
        const signed = signInstallationHttpRequest(
          signer,
          (requestInit.method ?? "GET").toUpperCase(),
          target,
          requestInit.body,
        );
        requestHeaders["x-monitoria-installation-proof"] =
          encodeInstallationProofHeader(signed);
      }
      response = await fetch(target, {
        ...requestInit,
        headers: requestHeaders,
        signal: controller.signal,
        redirect: "manual",
      });

      if (![301, 302, 303, 307, 308].includes(response.status)) break;

      const location = response.headers.get("location");
      if (!location) break;

      const next = new URL(location, target);
      const previous = new URL(target);

      // The 1.0.4 Core must never send auth, pairing codes or evidence to an
      // unexpected subdomain. 1.0.3 still uses its frozen redirect behavior.
      if ((getReportedRuntimeVersion() !== null || Boolean(signerOverride)) &&
          !isTrustedV104AgentRedirect(previous, next)) {
        throw new ApiError("Redirecionamento da API não autorizado.", 0, "untrusted_api_redirect");
      }
      const sameOwner =
        next.protocol === "https:" &&
        registrableDomain(next.hostname) === registrableDomain(previous.hostname);

      if (!sameOwner && headers.Authorization) {
        const { Authorization: _removed, ...rest } = headers;
        headers = rest;
      }

      if (
        (response.status === 302 || response.status === 303) &&
        requestInit.method &&
        requestInit.method !== "GET" &&
        requestInit.method !== "HEAD"
      ) {
        const { body: _removedBody, ...withoutBody } = requestInit;
        requestInit = { ...withoutBody, method: "GET" };
      }

      target = next.toString();
    }

    if (!response) throw new ApiError("A API não respondeu.", 0, null);

    const data = await parseJson(response);
    if (!response.ok) {
      const code = data && typeof data.error === "string" ? data.error : null;
      throw new ApiError(
        `A API retornou HTTP ${response.status}${code ? ` (${code})` : ""}.`,
        response.status,
        code,
      );
    }

    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Um evento da fila pode ter sobrevivido à troca/reparo do computador.
 * Nesse caso o eventId, os frames e o vídeo continuam válidos, mas a sessão
 * de captura pertence ao Agent anterior. O backend recusa apenas essa sessão
 * com 400 invalid_capture_session; repetir sem sessionId preserva o evento e
 * deixa o backend vinculá-lo à identidade atual sem enfraquecer autenticação.
 */
export function shouldRecoverInvalidCaptureSessionV102(
  error: unknown,
  sessionId: string | null | undefined,
) {
  return Boolean(sessionId) &&
    error instanceof ApiError &&
    error.status === 400 &&
    error.code === "invalid_capture_session";
}

/**
 * Transporte oficial do Agent 1.0.2 para acontecimentos.
 *
 * O endpoint v2 responde após a persistência durável (202) e nunca espera a
 * IA nem o vídeo. Compartilha o mesmo transporte seguro usado pelos workers
 * de clipe e compatibilidade para impedir regressões de Authorization.
 */
export async function submitCameraEventV102(
  baseUrl: string,
  token: string,
  event: LocalMotionEvent,
  ffmpegPath: string,
): Promise<EventSubmissionResponse> {
  const prepared = await prepareEventFramesForUpload(ffmpegPath, event);

  const submit = async (
    sessionId: string | null,
    recoveredAfterAgentRepair: boolean,
  ): Promise<EventSubmissionResponse> => {
    const envelope = {
      eventId: event.eventId,
      sessionId,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      localMetrics: {
        ...event.localMetrics,
        ...prepared.diagnostics,
        ...(recoveredAfterAgentRepair ? { captureSessionRecovery: "agent_repair" } : {}),
      },
      frames: prepared.frames,
    };
    const request = (path: string, body: unknown, timeoutMs: number) =>
      requestAgentJsonV102<EventSubmissionResponse>(baseUrl, token, path, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      }, timeoutMs);
    const scope = directEventPilotScope(event.cameraId, normalizeAgentApiBaseUrl(baseUrl));
    if (scope && !recoveredAfterAgentRepair) {
      const direct = await tryDirectEventPilot(scope, envelope, request);
      if (direct) return direct;
      // Missing ticket, incomplete upload or lost confirmation: the exact prepared
      // bytes and eventId go through the established durable Base64 path.
    }
    return request(`/api/agent/v2/cameras/${encodeURIComponent(event.cameraId)}/events`, envelope, 90_000);
  };

  try {
    return await submit(event.sessionId ?? null, false);
  } catch (error) {
    if (!shouldRecoverInvalidCaptureSessionV102(error, event.sessionId)) {
      throw error;
    }

    // Não altera o item durável: o mesmo eventId/evidência é reenviado apenas
    // sem a referência de sessão que ficou obsoleta após o re-pareamento.
    return submit(null, true);
  }
}

