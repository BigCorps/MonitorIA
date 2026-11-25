import { createAdminClient } from "@/src/lib/supabase/admin";
import { redeemVipMosaicPairing } from "@/src/lib/vip-mosaic-pairing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return redeemVipMosaicPairing(request, (args) => createAdminClient().rpc("pair_vip_mosaic_installation", args));
}
