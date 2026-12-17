import { createHash } from "node:crypto";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { mediaAsset } from "@/src/lib/media-kit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Vary": "Cookie",
};

function failure(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: privateHeaders });
}

export async function GET(_request: Request, { params }: { params: Promise<{ filename: string }> }) {
  try {
    const { filename } = await params;
    const asset = mediaAsset(filename);
    if (!asset) return failure(404, "Arquivo inexistente.");

    // Validate the session and the same MFA requirement as the private dashboard.
    const session = await createClient();
    const { data, error } = await session.auth.getClaims();
    if (error || !data?.claims?.sub) return failure(401, "Entre na sua conta.");
    const settings = await session.rpc("get_current_user_auth_settings");
    if (settings.error || !settings.data || typeof settings.data !== "object") {
      return failure(503, "Não foi possível verificar seu acesso.");
    }
    if (settings.data.effective_mfa_required === true && data.claims.aal !== "aal2") {
      return failure(403, "Conclua a autenticação em duas etapas.");
    }

    const userId = String(data.claims.sub);
    const organization = await getCurrentOrganization(userId);
    if (!organization) return failure(403, "Selecione uma empresa com plano vigente.");

    const result = await createAdminClient().rpc("monitoria_media_download", {
      p_user: userId, p_org: organization.id, p_filename: filename,
    });
    if (result.error) return failure(503, "Download temporariamente indisponível.");
    if (result.data === null) {
      // Distinguish an unavailable asset from an unpaid organization without
      // revealing anything to an unauthorized caller.
      const access = await createAdminClient().rpc("monitoria_media_access", {
        p_user: userId, p_org: organization.id,
      });
      if (access.error) return failure(503, "Não foi possível verificar seu acesso.");
      return access.data === true
        ? failure(503, "Arquivo temporariamente indisponível.")
        : failure(403, "Disponível apenas para clientes com pagamento vigente.");
    }
    if (typeof result.data !== "string") return failure(503, "Arquivo temporariamente indisponível.");
    const pdf = Buffer.from(result.data, "base64");
    if (pdf.length !== asset.bytes || createHash("sha256").update(pdf).digest("hex") !== asset.sha256) {
      return failure(503, "Arquivo temporariamente indisponível.");
    }
    return new Response(Uint8Array.from(pdf), {
      headers: {
        ...privateHeaders,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(pdf.length),
      },
    });
  } catch {
    return failure(503, "Download temporariamente indisponível.");
  }
}
