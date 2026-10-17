import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { requirePushActor } from "@/src/avisos/push-auth";
import { PushAccessError } from "@/src/avisos/push-server";
import { parseDashboardContext } from "@/src/lib/dashboard-origin";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false, noarchive: true } };
/**
 * Opaque outbox receipt, authenticated recipient and explicit organization.
 * The user-scoped RPC rechecks MFA/membership/retention; existing event pages
 * perform their usual RLS/Storage checks. No administrative evidence lookup.
 */
export default async function AvisoEvidencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const next = /^[0-9a-f-]{36}$/i.test(id) ? "/avisos/e/" + id : "/dashboard/avisos";
  const supabase = await createClient();
  const routing = /^[0-9a-f-]{36}$/i.test(id) ? await supabase.rpc("current_dashboard_context", { p_receipt: id }) : null;
  const context = routing && !routing.error ? parseDashboardContext(routing.data) : null;
  let actor;
  try {
    if (context?.organizationId) actor = await requirePushActor(new Request("https://receipt.internal", {
      headers: { "x-monitoria-organization": context.organizationId },
    }));
    else actor = await requirePushActor();
  }
  catch (error) {
    if (error instanceof PushAccessError) {
      if (error.status === 401) redirect("/login?next=" + encodeURIComponent(next));
      if (error.code === "mfa_required") redirect("/auth/mfa?next=" + encodeURIComponent(next));
      if (error.code === "organization_required") redirect("/onboarding");
    }
    throw new Error("Não foi possível verificar o acesso. Tente novamente.");
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  // The controlled Meta QA has no real event or receipt; explain this clearly
  // after authentication instead of presenting it as customer evidence.
  if (id==="00000000-0000-4000-8000-000000000000")
    return <main className="dashboard-content">
      <h1>Mensagem de teste</h1>
      <p>Esta notificação foi enviada apenas para validar o canal. Nenhuma ocorrência real ou gravação está associada ao teste.</p>
      <Link href="/dashboard/avisos">Voltar aos avisos</Link>
    </main>;
  const receipt=await supabase.rpc("aviso_evidence_receipt",{p_receipt:id,p_org:actor.organizationId});
  if(receipt.error || !receipt.data || typeof receipt.data!=="object" || Array.isArray(receipt.data)) notFound();
  const events=receipt.data.eventIds;
  if(!Array.isArray(events) || events.some(e=>typeof e!=="string" || !/^[0-9a-f-]{36}$/i.test(e))) notFound();
  // The authenticated recipient deliberately opened this organization's
  // evidence. Persist the same validated session selection before event links.
  const selected = await supabase.rpc("aviso_select_organization", { p_organization: actor.organizationId });
  if (selected.error) throw Error("Não foi possível selecionar a empresa deste aviso.");
  if(events.length===1) redirect("/dashboard/events/"+events[0]);
  return <main className="dashboard-content"><h1>Evidências do aviso</h1>
    {events.length ? events.map(event=><p key={event}><Link href={"/dashboard/events/"+event}>Abrir acontecimento autorizado</Link></p>) : <p>Este aviso informa uma condição operacional, sem imagem associada.</p>}
    <Link href="/dashboard/avisos">Voltar aos avisos</Link>
  </main>;
}

