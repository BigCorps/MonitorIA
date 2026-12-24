import { rm } from "node:fs/promises";
import path from "node:path";
import { fetchOrdinaryInferenceProfile, privateCaptureApiOrigin } from "./api.js";
import { resolvePaths, writeFileAtomic } from "./paths.js";
import type { RemoteCamera } from "./types.js";
import { captureFailure, configuredCaptureRelay, sameCaptureScope, verifiedOrdinaryGrant,
  type CaptureRelay, type OrdinaryCaptureScope, type RelayOutcome } from "./ordinary-capture-relay.js";

export const ORDINARY_PROFILE_TTL_MS = 60_000;
type Entry = { revision: string; profile: Record<string, unknown>; expiresAt: number };
type FetchProfile = typeof fetchOrdinaryInferenceProfile;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

/** No credentials, URLs or installation keys are ever persisted here. */
export class OrdinaryProfileSync {
  private cache = new Map<string, Entry>();
  private tail: Promise<void> = Promise.resolve();
  private generation = 0;
  private activeGeneration: number | undefined;
  private scope: { key: string; token: string } | undefined;
  private relayScope: OrdinaryCaptureScope | null = null;
  private relayTail: Promise<void> = Promise.resolve();
  constructor(
    private readonly fetchProfile: FetchProfile = fetchOrdinaryInferenceProfile,
    private readonly io: { write: (value: string) => Promise<void>; remove: () => Promise<void> } = {
      write: async value => writeFileAtomic(await this.target(), value),
      remove: async () => { await rm(await this.target(), { force: true }); },
    },
    private readonly relay: CaptureRelay | undefined = configuredCaptureRelay(),
  ) {}

  /** Test and controlled shutdown can await all pending local writes. */
  async settled(): Promise<void> { await this.tail; await this.relayTail; }

  private closeRelay() {
    this.relayScope=null;
    this.relay?.close();
  }

  private report(outcome: RelayOutcome, generation: number, current: () => boolean) {
    this.relayTail=this.relayTail.catch(()=>{}).then(async()=>{
      if (this.generation===generation && current()) await this.relay?.send(outcome);
    }).catch(()=>{if(this.generation===generation)this.closeRelay();});
    return this.relayTail;
  }

  private reportFailure(error: unknown, generation: number, current: () => boolean) {
    if (!this.relayScope || !current() || this.generation!==generation) return;
    const status=captureFailure(error);
    if ([500,502,503,504,522,524,"timeout","network_unavailable"].includes(status))
      return this.report({scope:this.relayScope,outcome:"failure",status},generation,current);
    // Explicit denial, unknown failure or rate limit stops the local grant.
    this.closeRelay();
  }

  /** The existing config request may fail before a profile request is made.
   * Fence outstanding results; no new request, no cached grant or stale profile renewal.
   */
  configurationFailed(error: unknown, current: () => boolean) {
    if (!this.relay || !current()) return;
    const generation=++this.generation;
    void this.reportFailure(error,generation,current);
  }

  private async target() {
    return path.join((await resolvePaths()).root, "ordinary-profiles.json");
  }

  clear(): void {
    this.generation++;
    this.closeRelay();
    this.scope = undefined;
    this.cache.clear();
    this.tail = this.tail.catch(() => {}).then(async () => {
      await this.io.remove();
    }).catch(() => {});
  }

  refresh(baseUrl: string, token: string, agentId: string, cameras: RemoteCamera[], current: () => boolean): void {
    if (!current()) return;
    const selected = cameras.filter(c => c.monitoringEnabled && c.monitoringAllowed === true &&
      uuid.test(c.id) && c.activeProfileId && uuid.test(c.activeProfileId) &&
      Number.isSafeInteger(c.activeProfileVersion) && Number(c.activeProfileVersion) > 0);
    const key = JSON.stringify([baseUrl, agentId, selected.map(c =>
      [c.id, c.activeProfileId, c.activeProfileVersion]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))]);
    if (this.scope?.key !== key || this.scope.token !== token) {
      if (this.scope) this.clear();
      this.scope = { key, token };
    }
    const generation = this.generation;
    if (this.activeGeneration === generation) return;
    this.activeGeneration = generation;
    this.tail = this.tail.catch(() => {}).then(async () => {
      if (!current() || generation !== this.generation) return;
      const next = new Map<string, Entry>();
      let relayOnline: RelayOutcome | undefined;
      // Four independent reads at a time; do not block the capture/PDV scheduler.
      for (let i = 0; i < selected.length; i += 4) {
        if (!current() || generation !== this.generation) return;
        await Promise.all(selected.slice(i, i + 4).map(async camera => {
          try {
            const prior = this.cache.get(camera.id);
            const compatible = prior && prior.profile.profileId === camera.activeProfileId &&
              prior.profile.version === camera.activeProfileVersion ? prior : undefined;
            const requestStarted = Date.now();
            const relayRequested = this.relay?.cameraId===camera.id && privateCaptureApiOrigin(baseUrl);
            const reply = relayRequested
              ? await this.fetchProfile(baseUrl, token, camera.id, compatible?.revision, true)
              : await this.fetchProfile(baseUrl, token, camera.id, compatible?.revision);
            if (!current() || generation!==this.generation) return;
            if (reply?.ok !== true || !digest.test(reply.revision)) {
              if(relayRequested)this.closeRelay();
              return;
            }
            const profile = reply.unchanged
              ? (compatible?.revision === reply.revision ? compatible.profile : undefined)
              : reply.profile;
            if (!profile || profile.cameraId !== camera.id ||
                profile.profileId !== camera.activeProfileId || profile.version !== camera.activeProfileVersion ||
                typeof profile.organizationId !== "string" || !uuid.test(profile.organizationId)) {
              if(relayRequested)this.closeRelay();
              return;
            }
            if(relayRequested){
              const scope:OrdinaryCaptureScope={purpose:"ordinary",organizationId:profile.organizationId,
                agentId,cameraId:camera.id,bindingId:camera.activeProfileId!,revision:reply.revision};
              const grant=verifiedOrdinaryGrant(reply.privateCaptureLease,scope,requestStarted);
              if(grant){
                if(this.relayScope && !sameCaptureScope(this.relayScope,scope))this.closeRelay();
                relayOnline={scope,outcome:"online",requestWallMs:requestStarted,grant};
              } else this.closeRelay();
            }
            next.set(camera.id, { revision: reply.revision, profile, expiresAt: requestStarted + ORDINARY_PROFILE_TTL_MS });
          } catch (error) {
            // Failed or revoked access is omitted, never refreshed from stale data.
            if(this.relay?.cameraId===camera.id) await this.reportFailure(error,generation,current);
          }
        }));
      }
      if (!current() || generation !== this.generation) return;
      for (const [id, value] of next) if (value.expiresAt <= Date.now()) next.delete(id);
      await this.io.write(JSON.stringify({
        schemaVersion: 1, agentId, cameras: Object.fromEntries(next),
      }));
      if (!current() || generation !== this.generation) return;
      this.cache = next;
      if (relayOnline && relayOnline.outcome==="online") {
        if(next.has(relayOnline.scope.cameraId)){
          this.relayScope=relayOnline.scope;
          await this.report(relayOnline,generation,current);
        } else this.closeRelay();
      }
    }).catch(async () => {
      if(generation===this.generation)this.closeRelay();
      this.cache.clear();
      await this.io.remove().catch(() => {});
    }).finally(() => {
      if (this.activeGeneration === generation) this.activeGeneration = undefined;
    });
  }
}
