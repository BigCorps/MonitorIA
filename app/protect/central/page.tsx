import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { PushAccessError } from "@/src/avisos/push-server";
import { protectAccount, protectMoney, protectPlans } from "../commercial";
import styles from "../protect.module.css";
import { createProtectOrder, createProtectSite } from "./actions";

export const metadata: Metadata = { title: "Central Protect", robots: { index: false, follow: false } };

const notices = new Map([
  ["organization_changed", "A organização ativa mudou. Confira a empresa e selecione novamente."],
  ["permission", "Peça a um administrador para alterar os estabelecimentos e pedidos."],
  ["site_name", "Informe um nome de estabelecimento entre 1 e 160 caracteres."],
  ["site_failed", "Não foi possível criar o estabelecimento."],
  ["site_created", "Estabelecimento criado."],
  ["selection", "Selecione um plano para ao menos um estabelecimento."],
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
          <p>{order.data.paid_at ? "Pagamento confirmado." : "Pedido registrado. O pagamento ainda não está disponível neste ambiente de validação."}</p>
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
