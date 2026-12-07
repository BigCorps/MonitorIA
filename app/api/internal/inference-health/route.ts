import { isolatedInferencePreview } from "@/src/inference-homolog/preview";
import { createAdminClient } from "@/src/lib/supabase/admin";
export const dynamic = "force-dynamic";

export async function GET() {
  if(!isolatedInferencePreview()) return new Response(null,{status:404});
  try {
    const {data,error}=await createAdminClient().rpc("inference_homolog_ready");
    return Response.json({ready:!error && data===true},{status:!error && data===true?200:503,
      headers:{"cache-control":"no-store"}});
  } catch {
    return Response.json({ready:false},{status:503,headers:{"cache-control":"no-store"}});
  }
}
