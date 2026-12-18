import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { vmpayDocuments } from "@/src/lib/help/vmpay";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Vary": "Cookie",
};

function failure(status: number, message: string) {
  return new Response(message, { status, headers: { ...privateHeaders, "Content-Type": "text/plain; charset=utf-8" } });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ document: string }> }) {
  try {
    const { document } = await params;
    const file = vmpayDocuments.find(({ id }) => id === document);
    if (!file) return failure(404, "Arquivo inexistente.");

    // The dashboard proxy validates live sessions. Recheck authentication and
    // MFA in the handler, just as the existing private media download does.
    const session = await createClient();
    const { data, error } = await session.auth.getClaims();
    if (error || !data?.claims?.sub || data.claims.is_anonymous === true) {
      const login = new URL("/login", request.url);
      login.searchParams.set("next", request.nextUrl.pathname);
      return NextResponse.redirect(login, { status: 303, headers: privateHeaders });
    }

    const settings = await session.rpc("get_current_user_auth_settings");
    if (settings.error || !settings.data || typeof settings.data !== "object" ||
        typeof settings.data.effective_mfa_required !== "boolean") {
      return failure(503, "Não foi possível verificar seu acesso.");
    }
    if (settings.data.effective_mfa_required && data.claims.aal !== "aal2") {
      const mfa = new URL("/auth/mfa", request.url);
      mfa.searchParams.set("next", request.nextUrl.pathname);
      return NextResponse.redirect(mfa, { status: 303, headers: privateHeaders });
    }

    const userId = String(data.claims.sub);
    const organization = await getCurrentOrganization(userId);
    if (!organization) return failure(403, "Selecione sua empresa no painel para baixar os documentos.");

    // Same private-bytea pattern used for the media kit, but no paid-plan
    // restriction: BigCorps authorized all signed-in customer memberships.
    const result = await createAdminClient().rpc("monitoria_vmpay_document_download", {
      p_user: userId, p_org: organization.id, p_filename: file.filename,
    });
    if (result.error || typeof result.data !== "string") {
      return failure(503, "Documento temporariamente indisponível. Tente novamente ou fale com o suporte.");
    }
    const pdf = Buffer.from(result.data, "base64");
    if (pdf.length !== file.bytes || createHash("sha256").update(pdf).digest("hex") !== file.sha256) {
      return failure(503, "Documento temporariamente indisponível. Fale com o suporte.");
    }
    return new Response(Uint8Array.from(pdf), {
      headers: {
        ...privateHeaders,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Content-Length": String(pdf.length),
      },
    });
  } catch {
    return failure(503, "Download temporariamente indisponível. Tente novamente.");
  }
}
