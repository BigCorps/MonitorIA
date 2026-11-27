import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { PushAccessError } from "@/src/avisos/push-server";
import { protectInstallationPreviewEnabled } from "@/src/protect/installation";
import { PairingForm } from "./PairingForm";
import { protectAccount, protectMoney, protectPlans } from "../commercial";
import styles from "../protect.module.css";
import { createProtectOrder, createProtectSite, manageProtectPix } from "./actions";

export const metadata: Metadata = { title: "Central Protect", robots: { index: false, follow: false } };

const notices = new Map([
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
  const [sites, subscriptions, order, history, organization] = await Promise.all([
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
      {protectInstallationPreviewEnabled() && canManage && !!sites.data?.length &&
        <PairingForm key={organizationId} organizationId={organizationId} sites={sites.data} />}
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
