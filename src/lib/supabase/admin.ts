import { createClient } from "@supabase/supabase-js";
import { isolatedInferencePreview, previewGateway } from "@/src/inference-homolog/preview";

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const pilot = process.env.MONITORIA_INFERENCE_HOMOLOG_ONLY === "1";
  if (pilot && !isolatedInferencePreview()) throw Error("inference_homolog_scope");
  const serviceRoleKey = pilot ? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error("Supabase administrativo não configurado.");
  }

  return createClient(url, serviceRoleKey, {
    ...(pilot ? { global:{fetch:previewGateway} } : {}),
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
