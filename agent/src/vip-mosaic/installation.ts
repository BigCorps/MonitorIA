import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateLocalInstallationKey } from "../v104/identity-verify.js";
import { encodeInstallationProofHeader, signInstallationHttpRequest, type InstallationSigner } from "../v104/request-proof.js";

import { VIP_MOSAIC_SETUP_PATH, type SetupPreview, type SetupReport } from "./setup-contract.js";

import { VIP_MOSAIC_MAP_PATH, type VipMosaicSetupMapAck, type VipMosaicSetupMap } from "./setup-map-contract.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const KEY_ID = /^[0-9a-f]{64}$/;
const PATHS = {
  pair: "/api/agent/vip-mosaic/pair",
  groups: "/api/agent/vip-mosaic/groups",
  pairingStatus: "/api/agent/vip-mosaic/pairing-status",
  configuration: "/api/agent/vip-mosaic/configuration",
  evidence: "/api/agent/vip-mosaic/evidence",
  publication: "/api/agent/vip-mosaic/publication",
  diagnostics: "/api/agent/vip-mosaic/diagnostics",
  setup: VIP_MOSAIC_SETUP_PATH,
  setupMap: VIP_MOSAIC_MAP_PATH,
} as const;

type MosaicCapacity = {
  revision: string;
  mode: "homologation" | "contract";
  state: "draft" | "active" | "paused" | "ended";
  cameraLimit: number;
  groupCameraLimit: number;
  groupLimit: number;
  durationMinutes: number;
  activeUntil: string | null;
  allowed: boolean;
};

function validCapacity(value: unknown): value is MosaicCapacity {
  const policy = value as MosaicCapacity | undefined;
  return !!policy && typeof policy.revision === "string" && UUID.test(policy.revision) &&
    ["homologation", "contract"].includes(policy.mode) && ["draft", "active", "paused", "ended"].includes(policy.state) &&
    Number.isInteger(policy.cameraLimit) && policy.cameraLimit >= 1 && policy.cameraLimit <= 64 &&
    Number.isInteger(policy.groupCameraLimit) && policy.groupCameraLimit >= 1 && policy.groupCameraLimit <= policy.cameraLimit &&
    Number.isInteger(policy.groupLimit) && policy.groupLimit >= 1 && policy.groupLimit <= 3 &&
    Number.isInteger(policy.durationMinutes) && policy.durationMinutes >= 1 && policy.durationMinutes <= 10080 &&
    (policy.activeUntil === null || typeof policy.activeUntil === "string" && Number.isFinite(Date.parse(policy.activeUntil))) &&
    typeof policy.allowed === "boolean";
}

export type VipMosaicConfiguration = {
  policy?: MosaicCapacity | null;
  fixedPilotApproved?: boolean;
  cameraLimit: number;
  cameras: { id: string; name: string }[];
  groups: { id: string; revision: string; cameraIds: string[] }[];
};

export type VipMosaicEvidenceBatch = {
  batchId: string;
  groupId: string;
  revision: string;
  events: { eventId: string; cameraId: string; startsAtMs: number; endsAtMs: number; frames: { capturedAtMs: number; imageBase64: string }[] }[];
};

export type VipMosaicMediaLabel = "start" | "peak" | "end" | "clip";
export type VipMosaicMediaManifest = { label: VipMosaicMediaLabel; capturedAt: string; bytes: number; sha256: string }[];

export type VipInstallationVault = {
  protect: (secret: string) => Promise<string>;
  reveal: (protectedSecret: string) => Promise<string>;
};

type StoredInstallation = {
  version: 1;
  origin: string;
  agentId: string;
  keyId: string;
  publicKeyPem: string;
  protectedPrivateKey: string;
};

async function readIdentity(file: string, origin: string): Promise<StoredInstallation | undefined> {
  const stored = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (stored === undefined) return undefined;
  if (stored.length > 16_384) throw new Error("invalid_vip_installation");
  const identity = JSON.parse(stored) as StoredInstallation;
  if (identity?.version !== 1 || identity.origin !== origin ||
      typeof identity.agentId !== "string" || !UUID.test(identity.agentId) ||
      typeof identity.keyId !== "string" || !KEY_ID.test(identity.keyId) ||
      typeof identity.publicKeyPem !== "string" || typeof identity.protectedPrivateKey !== "string") {
    throw new Error("invalid_vip_installation");
  }
  return identity;
}

export class VipMosaicInstallation {
  private constructor(
    private readonly origin: string,
    private readonly publicKeyPem: string,
    private readonly signer: InstallationSigner,
  ) {}

  get agentId() { return this.signer.agentId; }

  static async open(root: string, endpoint: string, vault: VipInstallationVault) {
    const url = new URL(endpoint);
    const local = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("invalid_vip_backend_origin");
    }
    const file = path.join(root, "vip-installation.json");
    await mkdir(root, { recursive: true, mode: 0o700 });
    let identity = await readIdentity(file, url.origin);
    if (!identity) {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      const candidate: StoredInstallation = {
        version: 1,
        origin: url.origin,
        agentId: randomUUID(),
        keyId: createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex"),
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
        protectedPrivateKey: await vault.protect(privateKey.export({ type: "pkcs8", format: "pem" }).toString()),
      };
      const temporary = path.join(root, `identity-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(candidate), { flag: "wx", mode: 0o600, flush: true });
        // Publish a complete identity once. Concurrent app launches must use the
        // same key even when the first network response was lost.
        await link(temporary, file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      } finally {
        await rm(temporary, { force: true });
      }
      identity = await readIdentity(file, url.origin);
      if (!identity) throw new Error("missing_vip_installation");
    }
    const { agentId, keyId, publicKeyPem, protectedPrivateKey } = identity;
    const privateKeyPem = await vault.reveal(protectedPrivateKey);
    validateLocalInstallationKey(privateKeyPem, publicKeyPem, keyId);
    return new VipMosaicInstallation(url.origin, publicKeyPem, { agentId, keyId, privateKeyPem });
  }

  async pair(code: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code) || Buffer.from(code, "base64url").toString("base64url") !== code) {
      throw new Error("invalid_vip_pairing_code");
    }
    const reply = await this.request("pair", { code, agentId: this.agentId, publicKeyPem: this.publicKeyPem });
    if (reply.agentId !== this.agentId) throw new Error("invalid_vip_pairing_response");
  }

  async registerGroup(request: { groupId: string; revision: string; previousRevision: string | null; cameraIds: readonly string[] }) {
    const { groupId, revision, previousRevision, cameraIds } = request;
    if (![groupId, revision, ...(previousRevision === null ? [] : [previousRevision]), ...cameraIds].every((id) => UUID.test(id)) ||
        cameraIds.length < 1 || cameraIds.length > 64 || new Set(cameraIds).size !== cameraIds.length) {
      throw new Error("invalid_vip_group");
    }
    const reply = await this.request("groups", { groupId, revision, previousRevision, cameraIds });
    if (reply.groupId !== groupId || reply.revision !== revision) throw new Error("invalid_vip_group_response");
  }

  async pairingStatus(signal?: AbortSignal) {
    const result = await this.request("pairingStatus", undefined, signal);
    if (typeof result.paired !== "boolean") throw new Error("invalid_vip_pairing_status");
    return result.paired;
  }

  async configuration(signal?: AbortSignal): Promise<VipMosaicConfiguration> {
    const reply = await this.request("configuration", undefined, signal);
    const value = reply.configuration as VipMosaicConfiguration | null;
    if (!value || (value.fixedPilotApproved !== undefined && typeof value.fixedPilotApproved !== "boolean") ||
        (value.policy != null && !validCapacity(value.policy)) ||
        (!Number.isInteger(value.cameraLimit) || value.cameraLimit < 1 || value.cameraLimit > 64) ||
        !Array.isArray(value.cameras) || value.cameras.length > 64 ||
        !value.cameras.every((camera) => camera && UUID.test(camera.id) && typeof camera.name === "string" && camera.name.length <= 240) ||
        !Array.isArray(value.groups) || value.groups.length > 64 ||
        !value.groups.every((group) => group && UUID.test(group.id) && UUID.test(group.revision) &&
          Array.isArray(group.cameraIds) && group.cameraIds.length > 0 && group.cameraIds.length <= 64 &&
          new Set(group.cameraIds).size === group.cameraIds.length && group.cameraIds.every((id) => UUID.test(id)))) {
      throw new Error("invalid_vip_configuration");
    }
    return value;
  }

  async checkOperationalStartup(groupId: string, revision: string, signal?: AbortSignal) {
    try {
      const current = await this.configuration(signal);
      if (!current.fixedPilotApproved) return { authorization: "unavailable", issue: "authorization_denied" } as const;
      if (!current.groups.some(({ id, revision: active }) => id === groupId && active === revision)) {
        return { authorization: "allowed", issue: "revision_changed" } as const;
      }
      return { authorization: "allowed", issue: null,
        authorizationDeadline: current.policy?.activeUntil ?? null } as const;
    } catch (error) {
      return error instanceof Error && error.message === "vip_request_denied"
        ? { authorization: "unavailable", issue: "authorization_denied" } as const
        : { authorization: "unknown", issue: "configuration_unavailable" } as const;
    }
  }

  /** Analysis acknowledgment. A media-upload acknowledgment is distinct. */
  async submitEvidence(batch: VipMosaicEvidenceBatch, signal?: AbortSignal) {
    const response = await this.request("evidence", batch, signal);
    if (response.batchId !== batch.batchId ||
        (response.state !== "analyzed" && response.state !== "awaiting_result" && response.state !== "deferred" && response.state !== "needs_review")) {
      throw new Error("invalid_vip_evidence_response");
    }
    return response.state;
  }

  async prepareMedia(batchId: string, eventId: string, manifest: VipMosaicMediaManifest, signal?: AbortSignal) {
    return this.request("publication", { action: "prepare", batchId, eventId, manifest }, signal);
  }

  async confirmMedia(batchId: string, eventId: string, signal?: AbortSignal) {
    return this.request("publication", { action: "confirm", batchId, eventId }, signal);
  }

  async reportDiagnostics(report: object, signal: AbortSignal) {
    await this.request("diagnostics", report, signal);
  }

  async setupHeartbeat(report: SetupReport, signal: AbortSignal) {
    const reply = await this.request("setup", { report }, signal);
    const { paired, previewAllowed, requestId, previewId } = reply;
    if (paired !== true || typeof previewAllowed !== "boolean" ||
        !(requestId === null || typeof requestId === "string" && UUID.test(requestId)) ||
        !(previewId === null || typeof previewId === "string" && UUID.test(previewId))) {
      throw new Error("invalid_vip_setup_response");
    }
    return { previewAllowed, requestId, previewId, policy: validCapacity(reply.policy) ? reply.policy : null };
  }

  async sendSetupPreview(preview: SetupPreview, signal: AbortSignal) {
    const reply = await this.request("setup", { preview }, signal);
    if (reply.previewId !== preview.id || typeof reply.receivedAt !== "string" ||
        !Number.isFinite(Date.parse(reply.receivedAt))) throw new Error("invalid_vip_setup_receipt");
    return { id: preview.id, receivedAt: reply.receivedAt };
  }

  async readSetupMap(source: string, signal: AbortSignal) {
    return (await this.readSetupState(source, signal)).map;
  }

  async readSetupState(source: string, signal: AbortSignal) {
    return this.request("setupMap", { action: "read", source }, signal);
  }

  async offerLegacyLayout(source: string, layout: Pick<VipMosaicSetupMap,"groupId"|"revision"|"width"|"height"|"tiles">, signal: AbortSignal) {
    await this.request("setupMap",{ action: "legacy", source, ...layout },signal);
  }

  async bindSetupMap(source: string, revision: string, signal: AbortSignal) {
    const reply = await this.request("setupMap", { action: "bind", source, revision }, signal);
    return reply.bound === true;
  }

  async confirmSetupMap(source: string, ack: VipMosaicSetupMapAck, signal: AbortSignal) {
    const reply = await this.request("setupMap", { action: "ack", source, ...ack }, signal);
    if (reply.confirmed !== true) throw new Error("vip_setup_map_superseded");
  }

  private async request(operation: keyof typeof PATHS, value?: object, cancel?: AbortSignal) {
    const target = new URL(PATHS[operation], this.origin).href;
    const body = value ? JSON.stringify(value) : null;
    const method = value ? "POST" : "GET";
    if (operation === "evidence" && Buffer.byteLength(body ?? "", "utf8") > 3_000_000) {
      throw new Error("vip_evidence_over_limit");
    }
    const proof = signInstallationHttpRequest(this.signer, method, target, body);
    const timeout = AbortSignal.timeout(operation === "evidence" ? 125_000 : operation === "publication" ? 95_000 : 15_000);
    const response = await fetch(target, {
      method, body, redirect: "error", signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout,
      headers: { "Content-Type": "application/json", "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (operation === "evidence" && (response.status === 400 || response.status === 413)) throw new Error("vip_invalid_evidence");
      if (response.status === 409) throw new Error("vip_request_conflict");
      throw new Error(response.status === 401 || response.status === 403 ? "vip_request_denied" : "vip_backend_unavailable");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("invalid_vip_backend_response");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > (operation === "setupMap" ? 320 * 1024 : operation === "configuration" ? 65536 : 4096)) {
          await reader.cancel();
          throw new Error("invalid_vip_backend_response");
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || !("ok" in data) || data.ok !== true) {
      throw new Error("invalid_vip_backend_response");
    }
    return data as Record<string, unknown>;
  }
}
