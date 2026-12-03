import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { serveVipMosaicSetup } from "@/src/lib/vip-mosaic-setup-transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") return new Response(null, { status: 404 });
  return serveVipMosaicSetup(request, {
    async session() {
      const client = await createClient();
      const { data: { user } } = await client.auth.getUser();
      const org = user && await getCurrentOrganization(user.id);
      return org ? { organizationId: org.id, role: org.role } : null;
    },
    read: (args) => createAdminClient().rpc("read_vip_mosaic_setup", args),
  });
}

export const GET = handle;
export const POST = handle;
