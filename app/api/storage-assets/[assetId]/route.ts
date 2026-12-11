import { NextResponse } from "next/server";
import {loadCameraDisplayGeometry} from "@/src/lib/camera-display-geometry";
import {correctedCameraImage} from "@/src/lib/camera-image-response";
import { z } from "zod";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { signedAssetLifetimeSeconds, signedEvidenceLifetimeSeconds } from "@/src/lib/storage-asset-retention";
import {
  consumeRateLimit,
  rateLimitHeaders,
} from "@/src/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ assetId: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
) {
  const user = await requireAuthenticatedUser();
  const { assetId } = await context.params;

  if (!z.string().uuid().safeParse(assetId).success) {
    return NextResponse.json(
      { ok: false, error: "invalid_asset_id" },
      { status: 400 },
    );
  }

  let rateLimit;
  try {
    rateLimit = await consumeRateLimit({
      scope: "signed-asset-url",
      subject: user.id,
      limit: 120,
      windowSeconds: 60,
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "rate_limit_unavailable" },
      { status: 503 },
    );
  }

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: "too_many_requests" },
      { status: 429, headers: rateLimitHeaders(rateLimit) },
    );
  }

  const supabase = await createClient();
  const { data: asset, error } = await supabase
    .from("storage_assets")
    .select("id,bucket,storage_path,status,deleted_at,kind,expires_at,event_id,organization_id,camera_id")
    .eq("id", assetId)
    .eq("status", "ready")
    .is("deleted_at", null)
    .maybeSingle();

  const signedLifetime = asset ? signedAssetLifetimeSeconds(asset.expires_at ?? null) : null;
  if (error || !asset || signedLifetime === null) {
    return NextResponse.json(
      { ok: false, error: "asset_not_found" },
      { status: 404 },
    );
  }

  // An asset may outlive its event while cleanup is delayed. Authorize through
  // the user/RLS client before using the administrative signing capability.
  let eventExpiresAt: string | null = null;
  if (asset.event_id) {
    const { data: event, error: eventError } = await supabase
      .from("events").select("id,expires_at").eq("id", asset.event_id)
      .eq("organization_id", asset.organization_id).is("deleted_at", null)
      .gt("expires_at", new Date().toISOString()).maybeSingle();
    if (eventError || !event) return NextResponse.json(
      { ok: false, error: "asset_not_found" }, { status: 404 },
    );
    eventExpiresAt=String(event.expires_at);
  }

  const wantsDownload =
    new URL(request.url).searchParams.get("download") === "1";
  const isPreservedClip =
    String(asset.kind) === "preserved_clip";

  const admin = createAdminClient();
  const lifetime=signedEvidenceLifetimeSeconds(asset.expires_at ?? null,eventExpiresAt);
  if (lifetime===null) return NextResponse.json(
    { ok: false, error: "asset_not_found" }, { status: 404 },
  );
  if(asset.camera_id&&["analysis_frame","event_keyframe"].includes(String(asset.kind))&&new URL(request.url).searchParams.get("original")!=="1"){
    const geometry=(await loadCameraDisplayGeometry(String(asset.organization_id),[String(asset.camera_id)]))[String(asset.camera_id)];
    try{
      const corrected=await correctedCameraImage(admin,request,{bucket:String(asset.bucket),path:String(asset.storage_path),geometry,id:assetId,maxBytes:8*1024*1024});
      if(corrected)return corrected;
    }catch{return NextResponse.json({ok:false,error:"asset_unavailable"},{status:503,headers:{"Cache-Control":"private, no-store"}});}
  }
  const { data: signed, error: signedError } =
    await admin.storage
      .from(String(asset.bucket))
      .createSignedUrl(
        String(asset.storage_path),
        lifetime,
        wantsDownload && isPreservedClip
          ? {
              download: `monitoria-evento-${assetId}.mp4`,
            }
          : undefined,
      );

  if (signedError || !signed?.signedUrl) {
    return NextResponse.json(
      { ok: false, error: "asset_unavailable" },
      { status: 503 },
    );
  }

  const response = NextResponse.redirect(
    signed.signedUrl,
    307,
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
