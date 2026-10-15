import { notFound, redirect } from "next/navigation";
import { requirePushActor } from "@/src/avisos/push-auth";
import { PushAccessError } from "@/src/avisos/push-server";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false, noarchive: true } };
/**
 * Reserved contract: id will be a FUTURE QUEUE RECEIPT, never an event/storage ID.
 * Authenticate and establish organization before lookup. Until the queue exists,
 * all authenticated IDs are indistinguishable 404s; never retrieve an event directly.
 */
export default async function AvisoEvidencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const next = /^[0-9a-f-]{36}$/i.test(id) ? "/avisos/e/" + id : "/dashboard/avisos";
  try { await requirePushActor(); }
  catch (error) {
    if (error instanceof PushAccessError) {
      if (error.status === 401) redirect("/login?next=" + encodeURIComponent(next));
      if (error.code === "mfa_required") redirect("/auth/mfa?next=" + encodeURIComponent(next));
      if (error.code === "organization_required") redirect("/onboarding");
    }
    throw new Error("Não foi possível verificar o acesso. Tente novamente.");
  }
  notFound();
}
