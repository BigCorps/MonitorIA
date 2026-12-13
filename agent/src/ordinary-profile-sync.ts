import { rm } from "node:fs/promises";
import path from "node:path";
import { fetchOrdinaryInferenceProfile } from "./api.js";
import { resolvePaths, writeFileAtomic } from "./paths.js";
import type { RemoteCamera } from "./types.js";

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
  constructor(
    private readonly fetchProfile: FetchProfile = fetchOrdinaryInferenceProfile,
    private readonly io: { write: (value: string) => Promise<void>; remove: () => Promise<void> } = {
      write: async value => writeFileAtomic(await this.target(), value),
      remove: async () => { await rm(await this.target(), { force: true }); },
    },
  ) {}

  /** Test and controlled shutdown can await all pending local writes. */
  settled(): Promise<void> { return this.tail; }

  private async target() {
    return path.join((await resolvePaths()).root, "ordinary-profiles.json");
  }

  clear(): void {
    this.generation++;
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
      // Four independent reads at a time; do not block the capture/PDV scheduler.
      for (let i = 0; i < selected.length; i += 4) {
        if (!current() || generation !== this.generation) return;
        await Promise.all(selected.slice(i, i + 4).map(async camera => {
          try {
            const prior = this.cache.get(camera.id);
            const compatible = prior && prior.profile.profileId === camera.activeProfileId &&
              prior.profile.version === camera.activeProfileVersion ? prior : undefined;
            const requestStarted = Date.now();
            const reply = await this.fetchProfile(baseUrl, token, camera.id, compatible?.revision);
            if (reply.ok !== true || !digest.test(reply.revision)) return;
            const profile = reply.unchanged
              ? (compatible?.revision === reply.revision ? compatible.profile : undefined)
              : reply.profile;
            if (!profile || profile.cameraId !== camera.id ||
                profile.profileId !== camera.activeProfileId || profile.version !== camera.activeProfileVersion ||
                typeof profile.organizationId !== "string" || !uuid.test(profile.organizationId)) return;
            next.set(camera.id, { revision: reply.revision, profile, expiresAt: requestStarted + ORDINARY_PROFILE_TTL_MS });
          } catch {
            // Failed or revoked access is omitted, never refreshed from stale data.
          }
        }));
      }
      if (!current() || generation !== this.generation) return;
      for (const [id, value] of next) if (value.expiresAt <= Date.now()) next.delete(id);
      await this.io.write(JSON.stringify({
        schemaVersion: 1, agentId, cameras: Object.fromEntries(next),
      }));
      this.cache = next;
    }).catch(async () => {
      this.cache.clear();
      await this.io.remove().catch(() => {});
    }).finally(() => {
      if (this.activeGeneration === generation) this.activeGeneration = undefined;
    });
  }
}
