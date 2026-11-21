import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { requirePushActor } from "@/src/avisos/push-auth";
import { PushAccessError } from "@/src/avisos/push-server";
import { parseDashboardContext } from "@/src/lib/dashboard-origin";
import { getEventDetail } from "@/src/lib/event-search-data";
import { pdvSaleReceiptHref } from "@/src/avisos/pdv-receipt";
import styles from "./evidence-receipt.module.css";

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
  // PDV notice: the RPC already rechecked recipient, MFA, membership and that
  // the receipt clip is still valid. The sale page re-authorizes the fiscal
  // record (bindings, terminals, entitlement, cutoff) before showing media.
  const pdvHref=pdvSaleReceiptHref(actor.organizationId,(receipt.data as Record<string,unknown>).pdvSale);
  if((receipt.data as Record<string,unknown>).pdvSale!==undefined){
    if(!pdvHref) notFound();
    const chosen = await supabase.rpc("aviso_select_organization", { p_organization: actor.organizationId });
    if (chosen.error) throw Error("Não foi possível selecionar a empresa deste aviso.");
    redirect(pdvHref);
  }
  const events=receipt.data.eventIds;
  if(!Array.isArray(events) || events.some(e=>typeof e!=="string" || !/^[0-9a-f-]{36}$/i.test(e))) notFound();
  // The authenticated recipient deliberately opened this organization's
  // evidence. Persist the same validated session selection before event links.
  const selected = await supabase.rpc("aviso_select_organization", { p_organization: actor.organizationId });
  if (selected.error) throw Error("Não foi possível selecionar a empresa deste aviso.");
  if(events.length===1) redirect("/dashboard/events/"+events[0]);

  // Com vários acontecimentos, o recibo NÃO pode apresentar links idênticos
  // sem contexto. Reusar a leitura RLS do detalhe, escopada à organização já
  // autorizada pela RPC, sem expor evidências/imagens em rota pública.
  const authorizedEvents = await Promise.all(events.slice(0, 24).map(
    (eventId: string) => getEventDetail(actor.organizationId, eventId)
  ));
  const visibleEvents = authorizedEvents.filter(
    (event): event is NonNullable<typeof event> => event !== null
  );
  const isVip = context?.variant === "vip";
  const formatTime = (date: string, timeZone: string) => {
    try {
      return new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short", timeStyle: "short",
        timeZone: timeZone || "America/Sao_Paulo",
      }).format(new Date(date));
    } catch {
      return new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
      }).format(new Date(date));
    }
  };

  return <main className={styles.page} data-variant={isVip ? "vip" : "standard"}>
    <div className={styles.container}>
      <div className={styles.overline}>MONITORIA · AVISOS</div>
      <h1>Evidências do aviso</h1>
      <p className={styles.intro}>
        {visibleEvents.length > 0
          ? `Este aviso reúne ${visibleEvents.length} acontecimentos. Selecione um para ver a gravação e as evidências disponíveis.`
          : "Nenhuma evidência está disponível para consulta neste momento."}
      </p>
      {visibleEvents.length > 0 ? <ol className={styles.list}>
        {visibleEvents.map((event, index) => <li key={event.id} className={styles.card}>
          <div className={styles.counter}>ACONTECIMENTO {index + 1}</div>
          <h2>{event.headline || "Acontecimento registrado"}</h2>
          <div className={styles.details}>
            <span><strong>Câmera:</strong> {event.cameraName || "Não informada"}</span>
            <span><strong>Horário:</strong> {formatTime(event.startedAt, event.timezone)}</span>
          </div>
          {event.summary && <p className={styles.summary}>{event.summary}</p>}
          <Link className={styles.primaryLink} href={"/dashboard/events/" + event.id}>
            Ver acontecimento e evidências <span aria-hidden="true">→</span>
          </Link>
        </li>)}
      </ol> : null}
      {events.length > 24 ? <p className={styles.note}>Este aviso reúne outros acontecimentos. Consulte o histórico no painel para visualizá-los.</p> : null}
      <Link className={styles.backLink} href="/dashboard/avisos">← Voltar aos avisos</Link>
    </div>
  </main>;
}

