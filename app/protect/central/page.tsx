import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { PushAccessError } from "@/src/avisos/push-server";
import { protectInstallationPreviewEnabled } from "@/src/protect/installation";
import { PairingForm } from "./PairingForm";
import { CurrentProtectStatus, LiveInventory } from "./LiveInventory";
import { protectAccount, protectMoney, protectPlans } from "../commercial";
import styles from "../protect.module.css";
import { createProtectOrder, createProtectSite, manageProtectPix, updateProtectDevice } from "./actions";

export const metadata: Metadata = { title: "Central Protect", robots: { index: false, follow: false } };

const notices = new Map([
  ["device_invalid", "Confira o nome e o equipamento selecionado."],
  ["device_queued", "Alteração registrada. O computador vai aplicá-la quando se comunicar com a Central."],
  ["device_failed", "Não foi possível alterar este equipamento. Confira se ele continua vinculado a uma instalação."],
  ["organization_changed", "A organização ativa mudou. Confira a empresa e selecione novamente."],
  ["permission", "Peça a um administrador para alterar os estabelecimentos e pedidos."],
  ["site_name", "Informe um nome de estabelecimento entre 1 e 160 caracteres."],
  ["site_failed", "Não foi possível criar o estabelecimento."],
  ["site_created", "Estabelecimento criado."],
  ["selection", "Selecione um plano para ao menos um estabelecimento."],
  ["pix_disabled", "A geração de Pix ainda está desabilitada neste ambiente."],
  ["pix_wait", "Aguarde alguns instantes antes de consultar ou gerar outra cobrança."],
  ["pix_unavailable", "Não foi possível consultar a cobrança agora. Tente novamente."],
  ["pix_not_started", "Gere a cobrança antes de consultar o banco."],
  ["pix_preparing", "A cobrança está sendo preparada. Aguarde antes de consultar novamente."],
  ["pix_pending", "O banco ainda não confirmou o pagamento."],
  ["pix_paid", "Pagamento confirmado e assinaturas atualizadas."],
  ["pix_expired", "O código Pix expirou. Se você já pagou, consulte a confirmação antes de preparar outro pedido."],
  ["pix_review", "A cobrança precisa de conferência. Aguarde antes de pagar novamente."],
  ["order_failed", "Não foi possível preparar o pedido. Confira os locais e planos selecionados."],
]);

async function readInventory(supabase: Awaited<ReturnType<typeof protectAccount>>["supabase"], organizationId: string) {
  const pageSize = 500;
  const queryPage = (offset: number) => supabase.from("protect_devices")
    .select("site_id,installation_id,device_id,name,operator,state,last_detection,paused_until,revision,applied_revision")
    .eq("organization_id", organizationId).is("removed_at", null)
    .order("site_id").order("device_id").range(offset, offset + pageSize - 1);
  const rows: NonNullable<Awaited<ReturnType<typeof queryPage>>["data"]> = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await queryPage(offset);
    if (page.error) return { data: null, error: page.error };
    rows.push(...page.data);
    if (page.data.length < pageSize) return { data: rows, error: null };
  }
}

export default async function ProtectCentral({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; notice?: string }>;
}) {
  let account;
  try {
    account = await protectAccount();
  } catch (error) {
    if (!(error instanceof PushAccessError)) throw error;
    const hint = error.message === "mfa_required"
      ? "Confirme a autenticação em duas etapas da sua conta e volte à Central Protect."
      : "A Central Protect precisa de uma organização ativa na sua conta MonitorIA.";
    return <main className={styles.shell}><section className={styles.section}>
      <h1>Central Protect</h1><p>{hint}</p><Link className={styles.primary} href="/dashboard">Abrir minha conta</Link>
    </section></main>;
  }
  const query = await searchParams;
  const chosenOrder = z.string().uuid().safeParse(query.order);
  const { supabase, organizationId, canManage } = account;
  const installationEnabled = protectInstallationPreviewEnabled();
  const [sites, subscriptions, order, history, organization, devices, health, installations] = await Promise.all([
    supabase.from("sites").select("id,name,timezone").eq("organization_id", organizationId).order("name"),
    supabase.from("protect_subscriptions").select("site_id,plan,paid_until").eq("organization_id", organizationId),
    canManage && chosenOrder.success
      ? supabase.from("protect_orders").select("id,amount_cents,paid_at").eq("organization_id", organizationId).eq("id", chosenOrder.data).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    canManage
      ? supabase.from("protect_orders").select("id,amount_cents,created_at,paid_at")
        .eq("organization_id", organizationId).order("created_at", { ascending: false }).limit(20)
      : Promise.resolve({ data: null, error: null }),
    supabase.from("organizations").select("name").eq("id", organizationId).single(),
    installationEnabled
      ? readInventory(supabase, organizationId)
      : Promise.resolve({ data: null, error: null }),
    installationEnabled
      ? supabase.from("protect_installation_health").select("site_id,installation_id,last_sync_at,network").eq("organization_id", organizationId)
      : Promise.resolve({ data: null, error: null }),
    installationEnabled
      ? createAdminClient().from("protect_installations").select("id,site_id").eq("organization_id", organizationId).is("revoked_at", null)
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (sites.error || subscriptions.error || order.error || history.error || organization.error || !organization.data) throw new Error("protect_central_unavailable");
  const activeBySite = new Map((subscriptions.data ?? []).map(row => [row.site_id, row]));
  const notice = typeof query.notice === "string" ? notices.get(query.notice) : undefined;
  const pixEnabled = process.env.MONITORIA_PROTECT_PIX_PREVIEW === "true";
  const charge = pixEnabled && order.data && !order.data.paid_at
    ? await createAdminClient().from("protect_pix_charges").select("status,copy_code,expires_at")
      .eq("order_id", order.data.id).maybeSingle()
    : { data: null, error: null };
  if (charge.error) throw new Error("protect_charge_unavailable");
  const now = Date.now();
  const installationBySite = new Map((installations.data ?? []).map(row => [row.site_id, row.id]));
  const registeredBySite = Map.groupBy((devices.data ?? []).sort((first, second) => first.name.localeCompare(second.name, "pt-BR")), device => device.site_id);
  const healthByInstallation = new Map((health.data ?? []).map(row => [row.installation_id, row]));
  const deviceLabels = { unknown: "Estado desconhecido", connected: "Conectado", checking: "Verificando ausência",
    absent: "Ausente", paused: "Proteção pausada" };
  const stamp = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

  return (
    <main className={styles.shell}>
      <header className={styles.brand}><Link href="/protect">MonitorIA Protect</Link></header>
      <section className={styles.section}>
        <h1>Central Protect</h1>
        <p><strong>{organization.data.name}</strong></p>
        <p>Consulte a assinatura de cada estabelecimento e prepare uma contratação ou renovação agrupada.</p>
        {notice && <p role="status" className={styles.notice}>{notice}</p>}
        {order.data && <section className={styles.card}>
          <h2>Pedido de {protectMoney(order.data.amount_cents)}</h2>
          {order.data.paid_at ? <p>Pagamento confirmado.</p> : pixEnabled ? <>
            {charge.data?.status === "pending" && Date.parse(charge.data.expires_at) > now &&
              <label className={styles.field}>Pix copia e cola
                <textarea value={charge.data.copy_code} readOnly rows={3} />
              </label>}
            {charge.data?.status === "review" ? <p>A cobrança precisa de conferência antes de um novo pagamento.</p>
              : <form action={manageProtectPix}>
                <input type="hidden" name="organization_id" value={organizationId} />
                <input type="hidden" name="order_id" value={order.data.id} />
                {charge.data
                  ? <button className={styles.primary} name="action" value="check" type="submit">Consultar pagamento</button>
                  : <button className={styles.primary} name="action" value="create" type="submit">Gerar Pix</button>}
              </form>}
          </> : <p>Pedido registrado. A cobrança Pix está desabilitada neste ambiente.</p>}
        </section>}
      </section>
      <section className={styles.section}>
        <h2>Estabelecimentos</h2>
        {sites.data?.length ? <>
          <form action={createProtectOrder}>
            <input type="hidden" name="request_id" value={randomUUID()} />
            <input type="hidden" name="organization_id" value={organizationId} />
            <div className={styles.grid}>
              {sites.data.map(site => {
                const subscription = activeBySite.get(site.id);
                const paidUntil = subscription ? new Date(subscription.paid_until) : null;
                const validity = paidUntil ? new Intl.DateTimeFormat("pt-BR", {
                  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
                }).format(paidUntil) : null;
                return <article className={styles.card} key={site.id}>
                  <h3>{site.name}</h3>
                  <p>{paidUntil ? (paidUntil.getTime() > now ? "Ativa até " : "Vencida em ") + validity : "Sem assinatura Protect"}</p>
                  {canManage && <label className={styles.field}>
                    Plano para {site.name}
                    <select name={"plan:" + site.id} defaultValue="">
                      <option value="">Deixar fora do pedido</option>
                      {Object.entries(protectPlans).map(([key, plan]) =>
                        <option key={key} value={key}>{plan.title} · {protectMoney(plan.cents)}</option>)}
                    </select>
                  </label>}
                </article>;
              })}
            </div>
            {canManage && <button className={styles.primary} type="submit">Preparar pedido</button>}
          </form>
        </> : <p>Adicione o primeiro local da sua organização para preparar uma assinatura.</p>}
      </section>
      {canManage && <section className={styles.section}>
        <h2>Adicionar estabelecimento</h2>
        <form action={createProtectSite}>
          <input type="hidden" name="organization_id" value={organizationId} />
          <label className={styles.field}>Nome do estabelecimento<input name="name" required maxLength={160} /></label>
          <button className={styles.primary} type="submit">Criar estabelecimento</button>
        </form>
      </section>}
      {installationEnabled && canManage && !!sites.data?.length &&
        <PairingForm key={organizationId} organizationId={organizationId} sites={sites.data} />}
      {installationEnabled && <LiveInventory measuredAt={now}><section id="equipamentos" className={styles.section}>
        <h2>Equipamentos e instalações</h2>
        {devices.error || health.error || installations.error
          ? <p>Não foi possível consultar as instalações agora.</p>
          : (sites.data ?? []).map(site => {
            const installation = installationBySite.get(site.id);
            const heartbeat = installation ? healthByInstallation.get(installation) : null;
            const heartbeatUntil = heartbeat ? Date.parse(heartbeat.last_sync_at) + 90_000 : 0;
            const fresh = heartbeat && heartbeatUntil > now;
            const paidUntil = Date.parse(activeBySite.get(site.id)?.paid_until ?? "") || 0;
            const active = paidUntil > now;
            const registered = registeredBySite.get(site.id) ?? [];
            const summary = !installation ? "Computador aguardando vínculo" : !fresh ? "Computador sem comunicação recente"
              : !active ? "Aguardando assinatura ativa" : heartbeat.network === "interrupted" ? "Rede interrompida"
                : heartbeat.network === "confirmed" ? "Rede confirmada" : "Verificando a rede";
            return <article className={styles.card} key={site.id}>
              <h3>{site.name}</h3>
              <p><CurrentProtectStatus until={fresh ? (active ? Math.min(heartbeatUntil, paidUntil) : heartbeatUntil) : 0}
                current={summary} stale={installation ? "Computador aguardando atualização" : summary} />{heartbeat && <> · Última comunicação em {stamp.format(new Date(heartbeat.last_sync_at))}</>}</p>
              {!registered.length && <p>Identifique os equipamentos no aplicativo Windows para que apareçam aqui.</p>}
              <ul className={styles.history}>
                {registered.map(device => {
                  const pending = device.revision > device.applied_revision;
                  const current = fresh && active && device.installation_id === installation;
                  const state = current && heartbeat.network === "confirmed" && device.state !== "paused"
                    ? deviceLabels[device.state as keyof typeof deviceLabels]
                    : device.paused_until * 1000 > now && current ? deviceLabels.paused : deviceLabels.unknown;
                  return <li key={device.device_id}>
                    <div>
                      <strong>{device.name}</strong>{device.operator && <> · {device.operator}</>} · <CurrentProtectStatus
                        until={current ? Math.min(heartbeatUntil, paidUntil, state === deviceLabels.paused ? device.paused_until * 1000 : Infinity) : 0}
                        current={state} stale={deviceLabels.unknown} />
                      {device.last_detection && <p>Última detecção registrada em {stamp.format(new Date(device.last_detection * 1000))}</p>}
                      {pending && <p>Alteração aguardando confirmação do computador.</p>}
                    </div>
                    {canManage && device.installation_id === installation && <form action={updateProtectDevice}>
                      <input type="hidden" name="organization_id" value={organizationId} />
                      <input type="hidden" name="site_id" value={site.id} />
                      <input type="hidden" name="device_id" value={device.device_id} />
                      <label className={styles.field}>Nome de {device.name}
                        <input name="device_name" defaultValue={device.name} maxLength={80} />
                      </label>
                      <button type="submit" name="operation" value="rename">Salvar nome</button>{" "}
                      <button type="submit" name="operation" value="pause_hour">Pausar por 1 hora</button>{" "}
                      <button type="submit" name="operation" value="pause_day">Pausar por 24 horas</button>{" "}
                      <button type="submit" name="operation" value="resume">Reativar</button>
                    </form>}
                  </li>;
                })}
              </ul>
            </article>;
          })}
      </section></LiveInventory>}
      <section className={styles.section}>
        <h2>Identificar equipamentos no Windows</h2>
        <div className={styles.grid}>
          <article className={styles.card}>
            <h3>Identificar em lote</h3>
            <p>Informe quantas maquininhas novas vai cadastrar. Desligue e religue apenas o Wi-Fi dessas maquininhas quando o assistente pedir. Confira os aparelhos antes de cadastrar.</p>
          </article>
          <article className={styles.card}>
            <h3>Identificar uma</h3>
            <p>Desconecte e reconecte uma única maquininha para confirmar qual aparelho você tem em mãos.</p>
          </article>
          <article className={styles.card}>
            <h3>Busca automática</h3>
            <p>Use a lista de aparelhos detectados quando já souber quais deseja acompanhar.</p>
          </article>
        </div>
      </section>
      {history.data?.length ? <section className={styles.section}>
        <h2>Pedidos recentes</h2>
        <ul className={styles.history}>
          {history.data.map(item => <li key={item.id}>
            <Link href={"/protect/central?order=" + item.id}>{protectMoney(item.amount_cents)}</Link>
            <span>{item.paid_at ? "Pago" : "Aguardando pagamento"}</span>
            <time dateTime={item.created_at}>{new Intl.DateTimeFormat("pt-BR", {
              dateStyle: "short", timeZone: "America/Sao_Paulo",
            }).format(new Date(item.created_at))}</time>
          </li>)}
        </ul>
      </section> : null}
    </main>
  );
}
