import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { AgentService } from "../service.js";
import { saveConfig } from "../config.js";
import { requestAgentJsonV102 } from "../v102/api.js";
import { compatibilityRecordFrom, type DiscoveryResult } from "../discovery/index.js";
import { setInstallationSigner, enableV104RuntimeVersion, getReportedRuntimeVersion } from "./signer-state.js";
import { protectInstallationPrivateKey, revealInstallationPrivateKey } from "./identity-protection.js";
import { validateLocalInstallationKey } from "./identity-verify.js";
import { enableV104RtspContinuity } from "./rtsp-continuity.js";
import {
  persistRecoveredInstallationIdentity,
  persistNewInstallationIdentity,
  persistPendingInstallationRecovery,
} from "./recovery-state.js";

const proto = AgentService.prototype as any;
const MARK = Symbol.for("monitoria.v104.installation-hardening");
const ENROLL_RETRY_MS = 5 * 60 * 1000;
type V104Service = any;

function generateInstallationIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const der = createPublicKey(publicKey).export({ type: "spki", format: "der" });
  const keyId = createHash("sha256").update(der).digest("hex");
  return { keyId, publicKeyPem: publicKey, privateKeyPem: privateKey };
}

async function activateExistingIdentity(service: V104Service) {
  setInstallationSigner(null);
  const local = service.config?.installationIdentity;
  if (!local) return false;
  const privateKeyPem: string = await revealInstallationPrivateKey(local.protectedPrivateKey, service.vault);
  validateLocalInstallationKey(privateKeyPem, local.publicKeyPem, local.keyId);
  setInstallationSigner({
    agentId: service.config.agentId,
    keyId: local.keyId,
    privateKeyPem,
  });
  return true;
}

/**
 * Chave privada instalada ficou inacessível (TPM/DPAPI/machine-id/conta).
 * Nunca apaga a chave anterior nem permite auto-substituição pelo bearer.
 * O backend só aceitará a troca após grant admin de 15min vinculado à
 * public key antiga; a chave NOVA prova posse na própria requisição.
 */
async function recoverInaccessibleIdentity(service: V104Service) {
  let config = service.config;
  if (!config?.installationIdentity || !service.token) return false;
  let pending = config.pendingInstallationRecovery;
  if (!pending) {
    const identity = generateInstallationIdentity();
    pending = {
      priorKeyId: config.installationIdentity.keyId,
      keyId: identity.keyId,
      publicKeyPem: identity.publicKeyPem,
      protectedPrivateKey: await protectInstallationPrivateKey(identity.privateKeyPem, service.vault),
    };
    // Persist before any network action, but DO NOT mutate live state
    // before the write succeeds: a disk-full error must not leave an
    // unsaved replacement key in memory.
    config = await persistPendingInstallationRecovery(config, pending, saveConfig);
    service.config = config;
  }
  if (pending.priorKeyId !== config.installationIdentity.keyId) {
    throw new Error("pending_recovery_prior_key_mismatch");
  }
  const signer = {
    agentId: config.agentId,
    keyId: pending.keyId,
    privateKeyPem: await revealInstallationPrivateKey(pending.protectedPrivateKey, service.vault),
  };
  validateLocalInstallationKey(signer.privateKeyPem, pending.publicKeyPem, pending.keyId);
  const recoveryResult = await requestAgentJsonV102<{ ok: boolean; recovered: boolean }>(
    config.apiBaseUrl,
    service.token,
    "/api/agent/installation/recover",
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        priorKeyId: pending.priorKeyId,
        keyId: pending.keyId,
        publicKeyPem: pending.publicKeyPem,
      }),
    },
    20_000,
    signer,
  );
  if (recoveryResult?.ok !== true || recoveryResult?.recovered !== true) {
    throw new Error("installation_recovery_not_confirmed");
  }
  // Commit the new key locally only AFTER server confirmation. This write
  // never deletes cameras, RTSP, queue, evidence, bearer or pairing.
  const promoted = await persistRecoveredInstallationIdentity(config, saveConfig);
  service.config = promoted;
  setInstallationSigner(signer);
  service.__v104Enrolled = true;
  service.logger.info("Identidade da instalação recuperada e validada pelo servidor.");
  // Initial bootstrap was unable to authenticate while the local key was
  // locked: retry configuration and RTSP reconciliation now that PoP works.
  await service.bootstrap();
  return true;
}

async function ensureInstallationEnrolled(service: V104Service) {
  if (service.__v104EnrollBusy || service.__v104Enrolled) return;
  if (!service.config || !service.token || service.shuttingDown) return;
  service.__v104EnrollBusy = true;
  try {
    let config = service.config;
    if (!config.installationIdentity) {
      const identity = generateInstallationIdentity();
      const protectedPrivateKey = await protectInstallationPrivateKey(identity.privateKeyPem, service.vault);
      // Persist BEFORE enrollment: if the response is lost after server
      // activation, the next boot can still prove possession of the key.
      config = await persistNewInstallationIdentity(
        config,
        {
          keyId: identity.keyId,
          publicKeyPem: identity.publicKeyPem,
          protectedPrivateKey,
        },
        saveConfig,
      );
      service.config = config;
    }
    try {
      await activateExistingIdentity(service);
    } catch {
      // Do not downgrade installed PoP to bearer-only. Recovery requires
      // explicit server grant; while pending, durable video/queue stay local.
      await recoverInaccessibleIdentity(service);
      return;
    }
    const enrollmentResult = await requestAgentJsonV102<{ok: boolean; enrolled: boolean}>(
      config.apiBaseUrl,
      service.token,
      "/api/agent/installation/enroll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          keyId: config.installationIdentity.keyId,
          publicKeyPem: config.installationIdentity.publicKeyPem,
        }),
      },
    );
    if (enrollmentResult?.ok !== true || enrollmentResult?.enrolled !== true) {
      throw new Error("installation_enrollment_not_confirmed");
    }
    service.__v104Enrolled = true;
    service.logger.info("Identidade de instalação protegida e validada pelo servidor.");
  } catch (error) {
    // Um problema temporário de rede ou schema nunca apaga configuração,
    // clipes, eventos ou câmeras. Retry é independente por instalação.
    const message = error instanceof Error ? error.message : String(error);
    service.logger.warn("Identidade v1.0.4: cadastro pendente; nova tentativa programada. " +
      message.replace(/[\r\n]/g, " ").slice(0, 180));
  } finally {
    service.__v104EnrollBusy = false;
  }
}

/** Instalar APÓS v103 e ANTES do scheduler explícito v102. */
export function installV104Runtime() {
  if (proto[MARK] === true) return;
  if (typeof proto.start !== "function" ||
      typeof proto.bootstrap !== "function" ||
      typeof proto.pair !== "function")
    throw new Error("monitoria_v104_baseline_missing");

  const baselineBootstrap = proto.bootstrap;
  const baselineStart = proto.start;
  const baselinePair = proto.pair;
  const baselineStatus = proto.statusPayload;
  const baselineDiagnose = proto.diagnosePayload;
  const baselineHandlers = proto.handlers;

  proto.bootstrap = async function(this: V104Service, ...args: any[]) {
    // Restaurar identidade ANTES da primeira sincronização autenticada.
    try {
      await activateExistingIdentity(this);
    } catch (error) {
      setInstallationSigner(null);
      this.logger.warn("Identidade local indisponível; recuperação autorizada necessária.");
    }
    return baselineBootstrap.apply(this, args);
  };

  proto.start = async function(this: V104Service, ...args: any[]) {
    const result = await baselineStart.apply(this, args);
    if (this.shuttingDown) return result;
    await ensureInstallationEnrolled(this);
    if (this.shuttingDown) return result;
    const timer = setInterval(() => void ensureInstallationEnrolled(this), ENROLL_RETRY_MS);
    this.timers.push(timer);
    return result;
  };

  proto.pair = async function(this: V104Service, ...args: any[]) {
    // Um código inválido não pode desativar a chave de uma instalação válida.
    // O bootstrap interno do novo pareamento limpa a identidade antiga apenas
    // DEPOIS que o servidor aceitar o código e substituir a configuração.
    const result = await baselinePair.apply(this, args);
    this.__v104Enrolled = false;
    await ensureInstallationEnrolled(this);
    return result;
  };

  // No unpair, o Core legado apaga a configuração. Limpar também o signer
  // em memória evita enviar requisições assinadas com identidade revogada.
  // A 1.0.3 permanece sem modificação.
  if (typeof baselineHandlers === "function") {
    proto.handlers = function(this: V104Service, ...args: any[]) {
      const handlers = baselineHandlers.apply(this, args);
      if (typeof handlers.unpair !== "function") return handlers;
      const previousUnpair = handlers.unpair;
      return {
        ...handlers,
        unpair: async (...payload: any[]) => {
          const result = await previousUnpair(...payload);
          setInstallationSigner(null);
          this.__v104Enrolled = false;
          return result;
        },
      };
    };
  }


  // Status local coerente com a versão distribuída; o Core funcional é v103.
  if (typeof baselineStatus === "function") {
    proto.statusPayload = async function(this: V104Service, ...args: any[]) {
      const status = await baselineStatus.apply(this, args);
      return { ...status, version: getReportedRuntimeVersion() ?? "1.0.4" };
    };
  }
  if (typeof baselineDiagnose === "function") {
    proto.diagnosePayload = async function(this: V104Service, ...args: any[]) {
      const diagnosis = await baselineDiagnose.apply(this, args);
      return { ...diagnosis, version: getReportedRuntimeVersion() ?? "1.0.4" };
    };
  }

  // O diagnóstico de compatibilidade da 1.0.3 fazia fetch direto com bearer.
  // Na 1.0.4 deve compartilhar o transporte assinado.
  proto.reportCompatibility = async function(
    this: V104Service,
    entry: DiscoveryResult,
    chosen: DiscoveryResult["streams"][number],
  ) {
    if (!this.config || !this.token) return;
    const record = compatibilityRecordFrom(entry, chosen, getReportedRuntimeVersion() ?? "1.0.4");
    try {
      await requestAgentJsonV102(this.config.apiBaseUrl, this.token,
        "/api/agent/compatibility", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(record),
        });
    } catch {
      this.logger.warn("Compatibilidade: comunicação temporariamente indisponível.");
    }
  };

  // The shared legacy Core still exports AGENT_VERSION=1.0.1.
  // Only this v104 executable reports its correct identity when pairing.
  enableV104RuntimeVersion();
  enableV104RtspContinuity();
  proto[MARK] = true;
}
