import { randomBytes } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { reportRtmpSetup } from "../api.js";
import { saveConfig, type StoredAgentConfigV2 } from "../config.js";
import { captureFrame } from "../ffmpeg.js";
import type { ConfigResponse, ProtectedCameraConfig } from "../types.js";
import type { SecretVault } from "../vault.js";
import { createRtmpKey, deriveRtmpSession, sealRtmpPreview } from "./rtmp-capability.js";
import type { ManagedRtmpPublisher, RtmpBridge, RtmpLan } from "./rtmp-bridge.js";
import { allowWindowsRtmpLan, privateWindowsRtmpLan } from "./rtmp-windows-lan.js";

type Publisher = ManagedRtmpPublisher & { configuredAddress: string };
type Setup = { id: string; publicKey: string; previewKey: CryptoKey; publisher: Publisher; ready: boolean; announced: boolean };

export class LocalRtmpSetup {
  private pending: Setup | null = null;
  private busy = false;
  private lan: RtmpLan | null = null;
  private firewallKey = "";

  constructor(private readonly bridge: RtmpBridge, private readonly vault: SecretVault) {}

  async sync(config: StoredAgentConfigV2, token: string, remote: ConfigResponse, ffmpeg: string, isCurrent: () => boolean) {
    if (this.busy) return;
    this.busy = true;
    const report = (body: Parameters<typeof reportRtmpSetup>[2]) => {
      if (!isCurrent()) throw new Error("setup_stopped");
      return reportRtmpSetup(config.apiBaseUrl, token, body);
    };
    try {
      if (!remote.rtmpSetupAvailable) {
        this.pending = null;
        if (this.lan) await this.bridge.configureManaged(null, []);
        this.lan = null;
        return;
      }
      const request = remote.rtmpSetup;
      if (request?.id !== this.pending?.id) this.pending = null;
      const revocations = remote.rtmpRevoke ?? [];
      const revoked = new Set(revocations.map((entry) => entry.id));
      const allowed = new Set(remote.cameras
        .filter((camera) => camera.monitoringAllowed === true || camera.entitlementReason === "trial_not_started")
        .map((camera) => camera.id));
      const bound = new Map<string, { local: ProtectedCameraConfig; publisher: Publisher }>();
      for (const [id, local] of Object.entries(config.cameras)) {
        if (!local.localRtmp || revoked.has(local.localRtmp.setupId)) continue;
        const publisher = JSON.parse(await this.vault.open(local.localRtmp.protectedPublisher)) as Publisher;
        bound.set(id, { local, publisher });
      }
      if (!request && !bound.size && !revocations.length) {
        if (this.lan) await this.bridge.configureManaged(null, []);
        this.lan = null;
        return;
      }

      let reason = "private_network";
      this.lan = await privateWindowsRtmpLan();
      if (!this.lan) {
        this.firewallKey = "";
      } else {
        const firewallKey = JSON.stringify(this.lan);
        if (firewallKey !== this.firewallKey) {
          try {
            await allowWindowsRtmpLan(this.lan);
            this.firewallKey = firewallKey;
          } catch {
            this.lan = null;
            this.firewallKey = "";
            reason = "firewall";
          }
        }
      }

      for (const { local, publisher } of bound.values()) {
        const changed = !this.lan || publisher.configuredAddress !== this.lan.address;
        if (Boolean(local.localRtmp!.networkChanged) !== changed) {
          const updated = await report({ op: "network", id: local.localRtmp!.setupId, changed }).catch(() => null);
          if (updated) local.localRtmp!.networkChanged = changed;
        }
      }

      if (request && !this.pending && request.browser_key && this.lan && Date.parse(request.expires_at) > Date.now()) {
        const key = await createRtmpKey();
        const { secret, previewKey } = await deriveRtmpSession(key.privateKey, request.browser_key, request.id);
        this.pending = {
          id: request.id, publicKey: key.publicKey, previewKey, ready: false, announced: false,
          publisher: { secret, readPassword: randomBytes(32).toString("base64url"), configuredAddress: this.lan.address },
        };
      }
      const allowedPublishers = [...bound].filter(([id]) => allowed.has(id)).map(([, item]) => item.publisher);
      const pending = this.pending;
      if (pending && this.lan && pending.publisher.configuredAddress === this.lan.address) {
        allowedPublishers.push({ ...pending.publisher, expiresAt: Date.parse(request!.expires_at) });
      }
      if (!isCurrent()) return;
      const active = await this.bridge.configureManaged(this.lan, allowedPublishers);
      if (!isCurrent()) return;

      if (active) {
        for (const revocation of revocations) {
          const current = config.cameras[revocation.camera_id];
          if (current?.localRtmp?.setupId === revocation.id) {
            delete config.cameras[revocation.camera_id];
            await saveConfig(config);
          }
          await report({ op: "revoked", id: revocation.id });
        }
      }
      if (!request) return;
      if (!this.lan || !active) {
        await report({ op: "failed", id: request.id, reason: this.lan ? "receiver" : reason });
        return;
      }
      const resumed = request.camera_id && config.cameras[request.camera_id]?.localRtmp?.setupId === request.id;
      if (request.state === "confirm" && resumed) {
        await report({ op: "connected", id: request.id });
        this.pending = null;
        return;
      }
      if (!pending || pending.publisher.configuredAddress !== this.lan.address) {
        await report({ op: "failed", id: request.id, reason: "restart" });
        return;
      }
      if (request.state !== "confirm" && !pending.announced) {
        await report({
          op: "preview", id: request.id, key: pending.publicKey, ready: false,
          envelope: await sealRtmpPreview(pending.previewKey, { address: this.lan.address, port: this.lan.publishPort }),
        });
        pending.announced = true;
      }
      if (request.state !== "confirm" && pending.ready) return;
      const readUrl = await this.bridge.managedReadUrl(pending.publisher);
      if (!readUrl) return;
      let image: Buffer;
      try {
        const frame = await captureFrame(ffmpeg, readUrl, request.id, { maxWidth: 320, quality: 8, prefix: "rtmp-setup" });
        try { image = await readFile(frame.path); }
        finally { await unlink(frame.path).catch(() => undefined); }
      } catch { return; }
      if (!isCurrent() || Date.parse(request.expires_at) <= Date.now() || image.length > 115_000) return;
      if (request.state !== "confirm") {
        await report({
          op: "preview", id: request.id, key: pending.publicKey, ready: true,
          envelope: await sealRtmpPreview(pending.previewKey, {
            address: this.lan.address, port: this.lan.publishPort, image: image.toString("base64"),
          }),
        });
        pending.ready = true;
        return;
      }
      if (!pending.ready) return;
      const reserved = await report({ op: "reserve", id: request.id });
      if (!reserved.cameraId || !isCurrent()) return;
      const previous = config.cameras[reserved.cameraId];
      if (previous && !previous.localRtmp) {
        await report({ op: "failed", id: request.id, reason: "binding" });
        return;
      }
      const next: ProtectedCameraConfig = {
        protectedRtsp: await this.vault.seal(readUrl),
        configuredAt: new Date().toISOString(),
        localRtmp: { setupId: request.id, protectedPublisher: await this.vault.seal(JSON.stringify(pending.publisher)) },
      };
      if (!isCurrent()) return;
      config.cameras[reserved.cameraId] = next;
      try { await saveConfig(config); }
      catch (error) {
        if (previous) config.cameras[reserved.cameraId] = previous;
        else delete config.cameras[reserved.cameraId];
        throw error;
      }
      await report({ op: "connected", id: request.id });
      this.pending = null;
    } finally { this.busy = false; }
  }
}
