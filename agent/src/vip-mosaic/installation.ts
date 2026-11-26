import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateLocalInstallationKey } from "../v104/identity-verify.js";
import { encodeInstallationProofHeader, signInstallationHttpRequest, type InstallationSigner } from "../v104/request-proof.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const KEY_ID = /^[0-9a-f]{64}$/;
const PATHS = {
  pair: "/api/agent/vip-mosaic/pair",
  groups: "/api/agent/vip-mosaic/groups",
  configuration: "/api/agent/vip-mosaic/configuration",
} as const;

export type VipMosaicConfiguration = {
  cameraLimit: number;
  cameras: { id: string; name: string }[];
  groups: { id: string; revision: string; cameraIds: string[] }[];
};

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
        cameraIds.length < 1 || cameraIds.length > 24 || new Set(cameraIds).size !== cameraIds.length) {
      throw new Error("invalid_vip_group");
    }
    const reply = await this.request("groups", { groupId, revision, previousRevision, cameraIds });
    if (reply.groupId !== groupId || reply.revision !== revision) throw new Error("invalid_vip_group_response");
  }

  async configuration(): Promise<VipMosaicConfiguration> {
    const reply = await this.request("configuration");
    const value = reply.configuration as VipMosaicConfiguration | null;
    if (!value || ![12, 24, 64].includes(value.cameraLimit) ||
        !Array.isArray(value.cameras) || value.cameras.length > 64 ||
        !value.cameras.every((camera) => camera && UUID.test(camera.id) && typeof camera.name === "string" && camera.name.length <= 240) ||
        !Array.isArray(value.groups) || value.groups.length > 64 ||
        !value.groups.every((group) => group && UUID.test(group.id) && UUID.test(group.revision) &&
          Array.isArray(group.cameraIds) && group.cameraIds.length <= 24 && group.cameraIds.every((id) => UUID.test(id)))) {
      throw new Error("invalid_vip_configuration");
    }
    return value;
  }

  private async request(operation: keyof typeof PATHS, value?: object) {
    const target = new URL(PATHS[operation], this.origin).href;
    const body = value ? JSON.stringify(value) : null;
    const method = value ? "POST" : "GET";
    const proof = signInstallationHttpRequest(this.signer, method, target, body);
    const response = await fetch(target, {
      method, body, redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) },
    });
    if (!response.ok) {
      await response.body?.cancel();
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
        if (bytes > (operation === "configuration" ? 65536 : 4096)) {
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
