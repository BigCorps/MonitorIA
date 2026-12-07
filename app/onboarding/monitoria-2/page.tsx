import { notFound } from "next/navigation";
import { CloudAssistant } from "@/app/dashboard/onboarding-dual-route/cloud-assistant";
import { candidateCameraQuantity, catalogPlanCode, candidatePlanFeatures } from "@/src/billing/catalog-v2";
import { parseCandidateCatalog } from "@/src/billing/catalog-v2-default";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { appConfig } from "@/src/lib/app-config";
import { getOrganizationCameraProductHealth } from "@/src/lib/camera-product-state-data";
import { createClient } from "@/src/lib/supabase/server";
import { candidateOnboardingEnabled } from "@/src/onboarding/candidate/flag";
import { SetupJourney, type SetupCamera } from "./setup-journey";

export const dynamic = "force-dynamic";
export const metadata = { title: "Configuração inicial", robots: { index: false, follow: false } };

export default async function OnboardingCandidate({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!candidateOnboardingEnabled()) notFound();
  const [params, db] = await Promise.all([searchParams, createClient()]);
  const claims = await db.auth.getClaims();
  const account = !claims.error && claims.data?.claims.sub ? await db.auth.getUser() : null;
  const user = account?.data.user;
  let verified = false;
  let canConfigure = false;
  let site: { id: string; name: string } | null = null;
  let cameras: SetupCamera[] = [];
  if (user?.email_confirmed_at) {
    const policy = await db.rpc("current_session_meets_mfa_policy");
    verified = !policy.error && policy.data === true;
  }
  if (verified && user) {
    const membership = await db.from("organization_members")
      .select("organization_id,role").eq("user_id", user.id).limit(2);
    if (!membership.error && membership.data?.length === 1) {
      const { organization_id: organizationId, role } = membership.data[0];
      const sites = await db.from("sites").select("id,name").eq("organization_id", organizationId)
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      site = sites.data;
      canConfigure = !sites.error && ["owner", "admin"].includes(role);
      const health = await getOrganizationCameraProductHealth(organizationId);
      const live = health.cameras.filter((camera) => camera.sourceKind === "live_camera");
      const preview = live.length ? await db.from("storage_assets").select("id,camera_id,captured_at")
        .eq("organization_id", organizationId).in("camera_id", live.map((camera) => camera.id))
        .eq("status", "ready").is("deleted_at", null).gt("expires_at", new Date().toISOString())
        .in("kind", ["analysis_frame", "event_keyframe"]).in("mime_type", ["image/jpeg", "image/png"])
        .not("captured_at", "is", null).order("captured_at", { ascending: false }).limit(100) : null;
      const latest = new Map<string, { id: string; captured_at: string }>();
      for (const row of preview?.data ?? []) if (!latest.has(row.camera_id)) latest.set(row.camera_id, row);
      cameras = live.map((camera) => ({
        id: camera.id, name: camera.name, siteName: camera.siteName, status: camera.status,
        connected: camera.cameraOnline && camera.cameraPaired && camera.imageReceived,
        previewId: latest.get(camera.id)?.id ?? null, capturedAt: latest.get(camera.id)?.captured_at ?? null,
      }));
    }
  }

  const catalog = parseCandidateCatalog(process.env.MONITORIA_CATALOG_V2_JSON);
  const plan = catalogPlanCode.safeParse(params.plan);
  const quantity = candidateCameraQuantity.safeParse(Number(params.quantidade));
  return <SetupJourney plans={candidatePlanFeatures(catalog)} incomingPlan={plan.data} incomingQuantity={quantity.data}
    resume={params.retomar === "1"} signedIn={!!user} verified={verified} canConfigure={canConfigure} hasSite={!!site}
    cameras={cameras} whatsappUrl={appConfig.whatsappUrl}
    cloudAssistant={site && verified ? <CloudAssistant siteId={site.id} siteName={site.name}
      defaultCameraCount={quantity.data ?? 1} backendEnabled={process.env.MONITORIA_ONBOARDING_CANDIDATE_CLOUD_REQUESTS === "1" && isCloudAssistedBackendActive()}
      canRequest={canConfigure} whatsappNumber={appConfig.whatsappNumber} /> : null} />;
}
