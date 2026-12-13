import { createHash } from "node:crypto";
import { CameraProfileSchema, CameraOperationalContextSchema } from "../contracts/camera-profile";
import { normalizePersistedCameraInstructions } from "./legacy-profile-instructions";

type Row = Record<string, unknown>;

/** Ordinary-event live profile only. Historical jobs must use their frozen context. */
export function buildOrdinaryProfile(input: {
  organizationId: string;
  cameraId: string;
  profile: Row;
  zones: Row[];
  timezone: string;
  intelligenceMode: unknown;
  sceneDensity: unknown;
}) {
  const metadata = input.profile.profile_metadata;
  const context = CameraOperationalContextSchema.safeParse(
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Row).operationalContext : undefined,
  );
  const profile = CameraProfileSchema.parse({
    cameraId: input.cameraId,
    profileVersion: Number(input.profile.version),
    ...(context.success ? { operationalContext: context.data } : {}),
    environmentDescription: input.profile.environment_description,
    monitoringGoals: normalizePersistedCameraInstructions(input.profile.monitoring_goals),
    ignoreInstructions: normalizePersistedCameraInstructions(input.profile.ignore_instructions),
    zones: input.zones.map(zone => ({
      id: zone.id, name: zone.name, type: zone.zone_type, polygon: zone.polygon,
      personRoleHint: zone.person_role_hint ?? "none", description: zone.description ?? "",
    })),
    timezone: input.timezone,
    intelligence: { mode: input.intelligenceMode ?? "auto", sceneDensity: input.sceneDensity ?? "normal" },
  });
  // Retain zone semantics. Never convert a fiscal exclusion into a global mask here.
  const payload = {
    organizationId: input.organizationId, cameraId: profile.cameraId,
    profileId: String(input.profile.id), version: profile.profileVersion,
    operationalContext: profile.operationalContext,
    environmentDescription: profile.environmentDescription,
    monitoringGoals: profile.monitoringGoals, ignoreInstructions: profile.ignoreInstructions,
    intelligenceMode: profile.intelligence.mode, sceneDensity: profile.intelligence.sceneDensity,
    timezone: profile.timezone,
    zones: profile.zones.map(zone => ({
      id: zone.id, name: zone.name, zone_type: zone.type, polygon: zone.polygon,
      personRoleHint: zone.personRoleHint, description: zone.description,
    })),
  };
  return { profile: payload, revision: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

/** Explicit opt-in for each authorized pilot installation; fail closed on empty config. */
export function ordinaryProfileAgentAllowed(agentId: string, configured: string | undefined): boolean {
  return (configured ?? "").split(",").map(value => value.trim()).filter(Boolean).includes(agentId);
}
