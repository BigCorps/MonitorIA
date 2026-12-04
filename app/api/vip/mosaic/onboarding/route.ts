import { readVipMosaicOnboardingState } from "@/src/lib/vip-mosaic-onboarding-server";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { serveVipMosaicOnboarding } from "@/src/lib/vip-mosaic-onboarding-transport";
import { useVipMosaicRc7Onboarding } from "@/src/lib/vip-mosaic-onboarding-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  return serveVipMosaicOnboarding(request, {
    async session() {
      const client = await createClient();
      const { data: { user } } = await client.auth.getUser();
      const org = user && await getCurrentOrganization(user.id);
      return org && useVipMosaicRc7Onboarding(org.id) ? { organizationId: org.id, role: org.role } : null;
    },
    read: readVipMosaicOnboardingState,
    image: (organization, installation) => createAdminClient().rpc("read_vip_mosaic_setup", {
      p_org: organization, p_agent: installation, p_request: false, p_image: true,
    }),
    activate: (organization, revision) => createAdminClient().rpc("request_vip_mosaic_operation", { p_org: organization, p_revision: revision }),
    publish: (organization, revision) => createAdminClient().rpc("publish_vip_mosaic_setup_map", { p_org: organization, p_revision: revision }),
    save: (organization, change, dimensions) => createAdminClient().rpc("save_vip_mosaic_onboarding", {
      p_org: organization, p_change: change, p_dimensions: dimensions,
    }),
  });
}

export const GET = handle;
export const POST = handle;
