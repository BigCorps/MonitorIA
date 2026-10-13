import "server-only";

import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipQaPreviewForOrganization } from "./qa-preview";
import type { VipDashboardSummary, VipProjectWorkspace } from "./dashboard";

function text(value: unknown) { return value == null ? "" : String(value); }

/** Read-only 24h view: no active contract, no payment, no camera provisioning. */
export async function getVipQaWorkspace(
  organizationId: string,
  projectId: string,
): Promise<VipProjectWorkspace | null> {
  const preview = await getVipQaPreviewForOrganization(organizationId);
  if (!preview || preview.projectId !== projectId) return null;
  const admin = createAdminClient();
  const [projectResult, trialResult, camerasResult, sitesResult, membersResult, featuresResult] = await Promise.all([
    admin.from("vip_projects").select("id,name,company_name,project_kind,objective,selected_plan_code,billing_cycle")
      .eq("id", preview.projectId).eq("organization_id", organizationId).eq("status", "payment_pending").maybeSingle(),
    admin.from("trial_runs").select("id")
      .eq("vip_project_id", preview.projectId).eq("organization_id", organizationId)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("cameras").select("id,name,site_id,status,source_kind")
      .eq("organization_id", organizationId).order("name"),
    admin.from("sites").select("id,name,timezone")
      .eq("organization_id", organizationId).order("name"),
    admin.from("organization_members").select("user_id,role")
      .eq("organization_id", organizationId),
    admin.from("vip_feature_catalog").select("code,display_name,description,stage")
      .order("sort_order"),
  ]);
  const error = projectResult.error ?? trialResult.error ?? camerasResult.error ??
    sitesResult.error ?? membersResult.error ?? featuresResult.error;
  if (error) throw new Error("vip_qa_dependencies_unavailable");
  if (!projectResult.data) return null;

  const trialId = trialResult.data?.id;
  const participants = trialId ? await admin.from("trial_run_cameras")
    .select("camera_id").eq("organization_id", organizationId)
    .eq("trial_run_id", trialId).neq("status", "removed") : null;
  if (participants?.error) throw new Error("vip_qa_cameras_unavailable");
  const selectedCameraIds = new Set((participants?.data ?? []).map(row => text(row.camera_id)));
  const siteById = new Map((sitesResult.data ?? []).map(row => [text(row.id), row]));
  const includedCameras = (camerasResult.data ?? [])
    .filter(row => selectedCameraIds.has(text(row.id)))
    .map(row => ({
      id: text(row.id), name: text(row.name),
      siteId: text(row.site_id),
      siteName: text(siteById.get(text(row.site_id))?.name) || "Local",
      status: text(row.status), sourceKind: text(row.source_kind),
    }));
  const countBySite = new Map<string, number>();
  for (const camera of includedCameras) {
    countBySite.set(camera.siteId, (countBySite.get(camera.siteId) ?? 0) + 1);
  }
  const project = projectResult.data;
  return {
    preview: true,
    project: {
      id: text(project.id), name: text(project.name), companyName: text(project.company_name),
      projectKind: text(project.project_kind), objective: project.objective ? text(project.objective) : null,
      planCode: text(project.selected_plan_code), billingCycle: project.billing_cycle ? text(project.billing_cycle) : null,
    },
    contract: {
      id: preview.contractId, status: "qa_preview",
      contractedCameras: preview.contractedCameras,
      includedCameras: preview.includedCameras,
      excessCameras: preview.excessCameras,
      periodStart: null, periodEnd: preview.expiresAt,
    },
    cameras: includedCameras,
    eligibleCameras: [],
    sites: (sitesResult.data ?? []).filter(site => countBySite.has(text(site.id))).map(site => ({
      id: text(site.id), name: text(site.name), timezone: text(site.timezone),
      cameraCount: countBySite.get(text(site.id)) ?? 0,
    })),
    members: (membersResult.data ?? []).map(member => ({
      userId: text(member.user_id), role: text(member.role), email: null,
    })),
    features: (featuresResult.data ?? []).map(feature => ({
      code: text(feature.code), displayName: text(feature.display_name),
      description: text(feature.description), stage: text(feature.stage),
      enabled: false, source: "qa_read_only",
    })),
  };
}

export async function getVipQaDashboardForOrganization(
  organizationId: string,
): Promise<VipDashboardSummary | null> {
  const qa = await getVipQaPreviewForOrganization(organizationId);
  if (!qa) return null;
  const workspace = await getVipQaWorkspace(organizationId, qa.projectId);
  if (!workspace) return null;
  const admin = createAdminClient();
  const [agents, balance] = await Promise.all([
    admin.from("agents").select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId).eq("status", "online"),
    admin.rpc("get_assistant_balance", { p_organization_id: organizationId }),
  ]);
  if (agents.error) throw new Error("vip_qa_agents_unavailable");
  const cameraIds = workspace.cameras.map(camera => camera.id);
  let events24h = 0;
  if (cameraIds.length) {
    const { count, error } = await admin.from("events").select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .in("camera_id", cameraIds)
      .gte("started_at", new Date(Date.now() - 86400000).toISOString()).is("deleted_at", null);
    if (error) throw new Error("vip_qa_events_unavailable");
    events24h = count ?? 0;
  }
  const balanceData = balance.data && typeof balance.data === "object" && !Array.isArray(balance.data)
    ? balance.data as Record<string, unknown> : {};
  const project = workspace.project;
  return {
    projects: [{
      id: project.id, name: project.name, companyName: project.companyName,
      projectKind: project.projectKind, planCode: project.planCode,
      billingCycle: project.billingCycle,
      contractedCameras: qa.contractedCameras,
      activeCameras: workspace.cameras.length,
      remainingCapacity: Math.max(0, qa.contractedCameras - workspace.cameras.length),
      activeSites: workspace.sites.length,
      enabledFeatures: 0, periodEnd: qa.expiresAt,
      isPreview: true,
    }],
    projectsCount: 1,
    contractedCameras: qa.contractedCameras,
    activeCameras: workspace.cameras.length,
    remainingCapacity: Math.max(0, qa.contractedCameras - workspace.cameras.length),
    activeSites: workspace.sites.length,
    events24h, agentsOnline: agents.count ?? 0,
    assistantRemaining: balanceData.totalRemaining == null ? null :
      Number(balanceData.totalRemaining) || 0,
  };
}
