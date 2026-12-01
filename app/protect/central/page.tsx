import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import QRCode from "qrcode";
import "@/app/dashboard/standard-onboarding-frame.css";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AvisosPushPanel } from "@/app/dashboard/avisos/push-panel";
import { AvisosPhonePanel } from "@/app/dashboard/avisos/phone-panel";
import { PushAccessError } from "@/src/avisos/push-server";
import { protectInstallationEnabled } from "@/src/protect/installation";
import { protectInstaller, protectProductionEnabled } from "@/src/protect/release";
import { protectEntryDestination } from "@/src/protect/entry";
import { PairingForm } from "./PairingForm";
import { CurrentProtectStatus, LiveInventory, ProtectTimeLeft, ProtectValidUntil } from "./LiveInventory";
import { protectAccount, protectMoney, protectPlans } from "../commercial";
import styles from "../protect.module.css";
import { protectPixAllowed } from "@/src/protect/payments";
import { protectAlertChannels, protectAlertAllowed, protectReadyChannels } from "@/src/protect/alerts";
import { createProtectOrder, createProtectSite, manageProtectPix, updateProtectDevice, manageProtectNotification, buyProtectNotificationCredits, startProtectCameraSetup } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Central Protect", robots: { index: false, follow: false } };

const onboardingSteps = [
  { key: "install", label: "Instalação", title: "Instale e conecte o aplicativo", hint: "Use o computador conectado à mesma rede dos seus aparelhos." },
  { key: "identify", label: "Aparelhos", title: "Identifique seus aparelhos", hint: "Cadastre os equipamentos pelo aplicativo no Windows e confira aqui quando eles aparecerem." },
  { key: "activation", label: "Ativação", title: "Escolha seu plano e ative a proteção", hint: "Pague pelo aplicativo do seu banco. A proteção começa assim que o pagamento for confirmado." },
] as const;

const notices = new Map([
  ["camera_setup_unavailable", "Não foi possível abrir a configuração de câmeras agora. Tente novamente em instantes."],
  ["alerts_invalid", "Confira o estabelecimento e o canal."],
  ["alerts_queued", "O teste foi enfileirado. Acompanhe a resposta em Envios recentes."],
  ["alerts_rate_limited", "Já existe um teste recente ou em processamento. Tente novamente depois de um minuto, quando o envio anterior terminar."],
  ["alerts_rate_limited_sms", "Já existe um SMS de teste recente ou em processamento. Tente novamente depois de um minuto, quando o envio anterior terminar."],
  ["alerts_rate_limited_whatsapp", "Já existe um WhatsApp de teste recente ou em processamento. Tente novamente depois de um minuto, quando o envio anterior terminar."],
  ["alerts_rate_limited_push", "Já existe um Push de teste recente ou em processamento. Tente novamente depois de um minuto, quando o envio anterior terminar."],
  ["alerts_unavailable", "Este canal ainda está indisponível para testes neste ambiente."],
  ["alerts_consent_required", "Conclua a ativação neste aparelho ou confirme seu celular nesta etapa. Depois, ative o canal para este estabelecimento."],
  ["alerts_saved", "Preferência salva."],
  ["alerts_purchase_failed", "Não foi possível preparar a compra. Verifique a assinatura do local."],
  ["device_invalid", "Confira o nome e o equipamento selecionado."],
  ["device_queued", "Alteração registrada. O computador vai aplicá-la quando se comunicar com a Central."],
  ["device_failed", "Não foi possível alterar este equipamento. Confira se ele continua vinculado a uma instalação."],
  ["organization_changed", "A organização ativa mudou. Confira a empresa e selecione novamente."],
  ["permission", "Peça a um administrador para alterar os estabelecimentos e pedidos."],
  ["site_name", "Informe um nome de estabelecimento entre 1 e 160 caracteres."],
  ["site_failed", "Não foi possível criar o estabelecimento."],
  ["site_created", "Estabelecimento criado."],
  ["equipment_required", "Identifique pelo menos um aparelho em cada estabelecimento novo antes de contratar."],
  ["selection", "Selecione um plano para ao menos um estabelecimento."],
  ["pix_already_open", "Há um Pix aguardando conclusão para pelo menos um dos locais escolhidos. Consulte o pedido anterior em Pedidos recentes."],
  ["pix_closed_unpaid", "O banco encerrou a cobrança sem pagamento. Você já pode preparar outro pedido."],
  ["pix_checking", "O pagamento está sendo consultado. A página vai atualizar o resultado."],
  ["pix_disabled", "A geração de Pix ainda está desabilitada neste ambiente."],
  ["pix_wait", "Aguarde alguns instantes antes de consultar ou gerar outra cobrança."],
  ["pix_unavailable", "Não foi possível consultar a cobrança agora. Tente novamente."],
  ["pix_not_started", "Gere a cobrança antes de consultar o banco."],
  ["pix_preparing", "A cobrança está sendo preparada. Aguarde antes de consultar novamente."],
  ["pix_pending", "O banco ainda não confirmou o pagamento."],
  ["pix_paid", "Pagamento confirmado e assinaturas atualizadas."],
  ["pix_expired", "O código Pix expirou. Aguardamos a confirmação do banco antes de liberar outro pedido para os mesmos locais."],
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
  searchParams: Promise<{ edit?: string; order?: string; step?: string; notice?: string; site?: string; event?: string; incident?: string }>;
}) {
  const query = await searchParams;
  const recoveryPath = query.step === "install" ? "/protect/central?step=install" : "/protect/central";
  let account;
  try {
    account = await protectAccount(false);
  } catch (error) {
    if (!(error instanceof PushAccessError)) throw error;
    if (error.message === "authentication_required" || error.message === "auth_unavailable") return <main className={styles.shell}><section className={styles.section}>
      <h1>Central Protect</h1><p>Não foi possível validar sua sessão. Para evitar redirecionamentos repetidos, entre novamente ou atualize a página.</p>
      <Link className={styles.primary} href={"/login?" + new URLSearchParams({ next: recoveryPath })}>Entrar na conta</Link>
      <form action="/auth/signout" method="post"><button type="submit">Encerrar sessão e entrar novamente</button></form>
      <p><Link href={recoveryPath} prefetch={false}>Tentar novamente</Link></p>
    </section></main>;
    if (error.message === "organization_required") return <main className={styles.shell}><section className={styles.section}>
      <h1>Central Protect</h1><p>Não foi possível selecionar um estabelecimento da sua conta. Confira seu cadastro ou entre novamente.</p>
      <Link className={styles.primary} href="/protect/start?recover=1" prefetch={false}>Voltar à configuração Protect</Link>
    </section></main>;
    if (error.message === "protect_release_unavailable") return <main className={styles.shell}><section className={styles.section}>
      <h1>Central Protect</h1><p>O acesso está reservado à etapa de validação.</p><Link href="/dashboard">Voltar para minha conta</Link>
    </section></main>;
    const hint = error.message === "mfa_required"
      ? "Confirme a autenticação em duas etapas da sua conta e volte à Central Protect."
      : "A Central Protect precisa de uma organização ativa na sua conta MonitorIA.";
    return <main className={styles.shell}><section className={styles.section}>
      <h1>Central Protect</h1><p>{hint}</p><Link className={styles.primary} href="/dashboard">Abrir minha conta</Link>
    </section></main>;
  }
  const chosenOrder = z.string().uuid().safeParse(query.order);
  const { supabase, organizationId, canManage } = account;
  const canStartCameras = canManage && (await protectEntryDestination(supabase, "/dashboard")) === "/protect/central";
  const installationEnabled = protectInstallationEnabled();
  const [sites, subscriptions, selectedOrder, history, organization, devices, health, openIncidents, installations] = await Promise.all([
    supabase.from("sites").select("id,name,timezone").eq("organization_id", organizationId).order("name"),
    supabase.from("protect_subscriptions").select("site_id,plan,paid_until").eq("organization_id", organizationId),
    canManage && chosenOrder.success
      ? supabase.from("protect_orders").select("id,amount_cents,paid_at,purpose").eq("organization_id", organizationId).eq("id", chosenOrder.data).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    canManage
      ? supabase.from("protect_orders").select("id,amount_cents,created_at,paid_at,purpose")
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
      ? supabase.from("protect_health_incidents").select("site_id,cause,started_at").eq("organization_id",organizationId).is("ended_at",null)
      : Promise.resolve({ data: null, error: null }),
    installationEnabled
      ? createAdminClient().from("protect_installations").select("id,site_id").eq("organization_id", organizationId).is("revoked_at", null)
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (sites.error || subscriptions.error || selectedOrder.error || history.error || organization.error || !organization.data) throw new Error("protect_central_unavailable");
  const activeBySite = new Map((subscriptions.data ?? []).map(row => [row.site_id, row]));
  const notice = typeof query.notice === "string" ? notices.get(query.notice) : undefined;
  const pixEnabled = protectPixAllowed(organizationId);
  const onboarding = canManage && installationEnabled && (subscriptions.data?.length ?? 0) === 0;
  const unpaidOrders = onboarding && pixEnabled && !chosenOrder.success && query.edit !== "1"
    ? (history.data ?? []).filter(item => item.purpose === "subscription" && !item.paid_at)
    : [];
  const closedOrders = unpaidOrders.length ? await createAdminClient().from("protect_pix_charges")
    .select("order_id").eq("status", "closed_unpaid").in("order_id", unpaidOrders.map(item => item.id)) : null;
  if (closedOrders?.error) throw new Error("protect_charge_unavailable");
  const closedIds = new Set((closedOrders?.data ?? []).map(row => row.order_id));
  const previousOrder = unpaidOrders.find(item => !closedIds.has(item.id));
  const order = selectedOrder.data ?? (!chosenOrder.success ? previousOrder : undefined);
  const [charge, orderSites] = await Promise.all([
    pixEnabled && order && !order.paid_at
      ? createAdminClient().from("protect_pix_charges").select("status,copy_code,expires_at,created_at")
        .eq("order_id", order.id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    order?.purpose === "subscription"
      ? supabase.from("protect_order_sites").select("site_id,plan,amount_cents")
        .eq("organization_id", organizationId).eq("order_id", order.id).order("site_id")
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (charge.error || orderSites.error) throw new Error("protect_charge_unavailable");
  const requestedEvent = z.string().uuid().safeParse(query.event);
  const requestedIncident = z.string().uuid().safeParse(query.incident);
  const [direct, incident] = await Promise.all([
    installationEnabled && requestedEvent.success ? supabase.from("protect_occurrences")
      .select("id,site_id,kind,observed_at,device_name").eq("organization_id", organizationId).eq("id", requestedEvent.data).maybeSingle() : null,
    installationEnabled && requestedIncident.success ? supabase.from("protect_health_incidents")
      .select("id,site_id,cause,started_at,ended_at,closure").eq("organization_id", organizationId).eq("id", requestedIncident.data).maybeSingle() : null,
  ]);
  const alertSite = (sites.data ?? []).find(site => site.id === (direct?.data?.site_id ?? incident?.data?.site_id ?? query.site)) ?? sites.data?.[0];
  const enabledAlertChannels = protectAlertAllowed(organizationId) ? protectReadyChannels() : [];
  const alerts = installationEnabled && alertSite ? await Promise.all([
    supabase.from("protect_notification_preferences").select("channel").eq("organization_id", organizationId)
      .eq("site_id", alertSite.id).eq("user_id", account.userId),
    supabase.from("protect_occurrences").select("id,kind,observed_at,device_name").eq("organization_id", organizationId)
      .eq("site_id", alertSite.id).order("observed_at", { ascending: false }).limit(20),
    supabase.from("protect_deliveries").select("id,channel,state,created_at,occurrence_id,incident_id,incident_stage")
      .eq("organization_id", organizationId).eq("site_id", alertSite.id).order("created_at", { ascending: false }).limit(12),
    createAdminClient().rpc("protect_alert_balance", { p_org: organizationId, p_site: alertSite.id, p_user: account.userId }),
    canManage ? createAdminClient().from("addon_catalog").select("code,amount_cents,configuration")
      .in("code", ["assistant_pack_100", "assistant_pack_500", "assistant_pack_2000"])
      .eq("is_active", true).eq("currency", "BRL").order("amount_cents") : null,
    supabase.from("protect_health_incidents").select("id,site_id,cause,started_at,ended_at,closure").eq("organization_id",organizationId)
      .eq("site_id",alertSite.id).order("started_at",{ascending:false}).limit(10),
  ]) : null;
  const now = Date.now();
  const pixExpiry = charge.data ? Date.parse(charge.data.expires_at) : 0;
  const pixInReview = charge.data?.status === "review" ||
    (charge.data?.status === "preparing" && now - Date.parse(charge.data.created_at) >= 60_000);
  const siteNames = new Map((sites.data ?? []).map(site => [site.id, site.name]));
  const installationBySite = new Map((installations.data ?? []).map(row => [row.site_id, row.id]));
  const registeredBySite = Map.groupBy((devices.data ?? []).sort((first, second) => first.name.localeCompare(second.name, "pt-BR")), device => device.site_id);
  const interruptionsBySite = new Map((openIncidents.data ?? []).map(row => [row.site_id,row]));
  const healthByInstallation = new Map((health.data ?? []).map(row => [row.installation_id, row]));
  const requestedStep = onboardingSteps.findIndex(step => step.key === (query.step === "plan" || query.step === "payment" ? "activation" : query.step));
  const returningToOrder = !!order && (selectedOrder.data != null || charge.data?.status !== "closed_unpaid");
  const readySites = new Set((devices.data ?? []).filter(device => installationBySite.get(device.site_id) === device.installation_id).map(device => device.site_id));
  const hasRegisteredEquipment = readySites.size > 0;
  const purchasableSites = (sites.data ?? []).filter(site => readySites.has(site.id) || activeBySite.has(site.id));
  const phoneChannels = enabledAlertChannels.filter((channel): channel is "sms" | "whatsapp" => channel !== "push");
  const setupStep = !installationBySite.size ? 0 : !hasRegisteredEquipment ? 1 : 2;
  const optionalAlerts = onboarding && query.step === "alerts" && setupStep === 2 && !returningToOrder;
  const waitingForExpiredPix = charge.data?.status === "pending" && pixExpiry <= now;
  const recoverInstallation = setupStep === 0 && !selectedOrder.data && waitingForExpiredPix;
  const suggestedStep = returningToOrder && !recoverInstallation ? 2 : setupStep;
  const latestAvailableStep = returningToOrder || setupStep === 2 ? 2 : setupStep;
  const stepIndex = requestedStep < 0 ? suggestedStep : Math.min(requestedStep, latestAvailableStep);
  const step = onboardingSteps[stepIndex];
  const show = (key: typeof step.key | "alerts") => !onboarding || (optionalAlerts ? key === "alerts" : step.key === key);
  const alertNotice = query.notice?.startsWith("alerts_") ? notice : undefined;
  const alertsHref = "/protect/central?" + new URLSearchParams({ step: "alerts", ...(alertSite ? { site: alertSite.id } : {}) }) + "#avisos-protect";
  const stepHref = (index: number) => "/protect/central?" + new URLSearchParams({
    step: onboardingSteps[index].key,
    ...(alertSite ? { site: alertSite.id } : {}),
    ...(order ? { order: order.id } : {}),
  });
  const showOrder = show("activation") && !!order;
  const pixCode = showOrder && charge.data?.status === "pending" && pixExpiry > now ? charge.data.copy_code : null;
  let pixQr: string | null = null;
  if (pixCode) {
    try {
      const svg = await QRCode.toString(pixCode, { type: "svg", margin: 4, errorCorrectionLevel: "M" });
      pixQr = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
    } catch {
      // A valid Pix code remains usable via copy and paste if encoding fails.
    }
  }
  const deviceLabels = { unknown: "Estado desconhecido", connected: "Conectado", checking: "Verificando ausência",
    absent: "Ausente", paused: "Proteção pausada" };
  const stamp = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

  return (
    <LiveInventory measuredAt={now} refreshEnabled={(installationEnabled && (show("install") || show("identify") || show("alerts"))) ||
      (showOrder && pixEnabled && !!charge.data && ["preparing","pending"].includes(charge.data.status) && (!pixInReview || pixExpiry > now))}>
    <main className={onboarding ? `standard-onboarding-shell ${styles.wizard}` : styles.shell}>
      {onboarding ? <>
        <header className="standard-onboarding-header">
          <Link href="/protect/central" className="standard-onboarding-brand">Monitor<span>IA</span> <small>PROTECT</small></Link>
          <div className="standard-onboarding-account">
            <span>{organization.data.name}</span>
            <form action="/auth/signout" method="post"><button type="submit">Sair</button></form>
          </div>
        </header>
        <nav className={`standard-onboarding-progress ${styles.protectProgress}`} aria-label="Etapas da configuração Protect">
          {onboardingSteps.map((item, index) => index < stepIndex
            ? <Link key={item.key} href={stepHref(index)} data-complete="true"><b aria-hidden="true">{index + 1}</b><span>{item.label}</span></Link>
            : <span key={item.key} className={styles.stepIndicator} aria-current={index === stepIndex ? "step" : undefined}
              data-current={index === stepIndex}><b aria-hidden="true">{index + 1}</b><span>{item.label}</span></span>
          )}
        </nav>
      </> : <header className={styles.brand}><Link href="/protect">MonitorIA Protect</Link></header>}
      <div className={onboarding ? styles.wizardBody : undefined}>
      <section className={styles.section}>
        <h1>{optionalAlerts ? "Configure seus avisos (opcional)" : onboarding ? step.title : "Central Protect"}</h1>
        {onboarding ? <p>{optionalAlerts ? "Escolha os canais de sua preferência. Você pode configurar agora ou após contratar." : step.hint}</p> : <>
          <p><strong>{organization.data.name}</strong></p>
          <p>Consulte a assinatura de cada estabelecimento e prepare uma contratação ou renovação agrupada.</p>
        </>}
        {notice && !alertNotice && <p role="status" className={styles.notice}>{notice}</p>}
        {!onboarding && !!alertSite && !alerts?.[0].data?.some(item => enabledAlertChannels.includes(item.channel)) && <div className={styles.alertCallout}>
          <strong>Configure seus avisos</strong><p>Escolha pelo menos um canal para receber notificações do Protect. O monitoramento registra acontecimentos mesmo sem um canal configurado.</p>
          <Link className={styles.primary} href="#avisos-protect">Configurar avisos</Link>
        </div>}
        {onboarding && step.key === "install" && waitingForExpiredPix && <p className={styles.notice}>
          Você já pode configurar seus aparelhos. O banco ainda está conferindo o Pix vencido.{" "}
          <Link href={stepHref(2)}>Consultar cobrança anterior</Link>
        </p>}
        {showOrder && order && <section className={`${styles.card} ${styles.pixCheckout}`}>
          <h2>{order.purpose === "credits" ? "Créditos de avisos" : "Pedido"} · {protectMoney(order.amount_cents)}</h2>
          {!!orderSites.data?.length && <ul className={styles.history}>
            {orderSites.data.map(line => <li key={line.site_id}>
              <strong>{siteNames.get(line.site_id) ?? "Estabelecimento"}</strong>
              <span>{line.plan === "annual" ? protectPlans.annual.title : protectPlans.monthly.title}</span>
              <span>{protectMoney(line.amount_cents)}</span>
            </li>)}
          </ul>}
          {order.paid_at ? <p>Pagamento confirmado em {stamp.format(new Date(order.paid_at))}.</p> : pixEnabled ? <>
            {charge.data?.status === "pending" && <ProtectValidUntil until={pixExpiry} expired={
              <p>O código Pix expirou. Aguardamos a confirmação do banco antes de liberar outro pedido para os mesmos locais.</p>
            }>
              <p>Aguardando confirmação do banco. O código vence em <ProtectTimeLeft until={pixExpiry}/>.</p>
              {pixQr && <figure className={styles.pixQr}>
                {/* The QR is generated on the server from this authenticated order. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={pixQr} width={240} height={240} alt="QR Code do Pix" />
                <figcaption>Abra a opção Pix no aplicativo do seu banco e escaneie o código.</figcaption>
              </figure>}
              {pixCode && <label className={styles.field}>Pix copia e cola
                <textarea value={pixCode} readOnly rows={3} />
              </label>}
            </ProtectValidUntil>}
            {!charge.data && order.purpose === "subscription" && <p>
              <Link className={styles.secondary} href="/protect/central?step=activation&edit=1">Alterar plano ou estabelecimento</Link>
            </p>}
            {charge.data?.status === "preparing" && !pixInReview && <p>Preparando o Pix. Acompanhe nesta página.</p>}
            {charge.data?.status === "closed_unpaid" ? <p>O banco encerrou esta cobrança sem pagamento.</p>
              : pixInReview ? <p>A cobrança precisa de conferência antes de um novo pagamento.</p>              : <form action={manageProtectPix}>
                <input type="hidden" name="organization_id" value={organizationId} />
                <input type="hidden" name="order_id" value={order.id} />
                {charge.data
                  ? <button className={styles.primary} name="action" value="check" type="submit">Confirmar pagamento</button>
                  : <button className={styles.primary} name="action" value="create" type="submit">Gerar Pix</button>}
              </form>}
          </> : <p>Pedido registrado. A cobrança Pix está desabilitada neste ambiente.</p>}
        </section>}
      </section>
      {show("activation") && (!onboarding || !showOrder || charge.data?.status === "closed_unpaid") && <section className={styles.section}>
        <h2>Planos por estabelecimento</h2>
        {onboarding && hasRegisteredEquipment && !order && <p className={styles.notice}>Você pode ativar a proteção agora e configurar os avisos depois. <Link href={alertsHref}>Configurar avisos agora (opcional)</Link>.</p>}
        {purchasableSites.length ? <>
          <form action={createProtectOrder} data-protect-editing>
            <input type="hidden" name="request_id" value={randomUUID()} />
            <input type="hidden" name="organization_id" value={organizationId} />
            <div className={styles.grid}>
              {purchasableSites.map(site => {
                const subscription = activeBySite.get(site.id);
                const paidUntil = subscription ? new Date(subscription.paid_until) : null;
                const validity = paidUntil ? new Intl.DateTimeFormat("pt-BR", {
                  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
                }).format(paidUntil) : null;
                return <article className={styles.card} key={site.id}>
                  <h3>{site.name}</h3>
                  <p>{paidUntil ? <ProtectValidUntil until={paidUntil.getTime()} expired={<>Vencida em {validity}</>}>
                    Ativa até {validity} · restam <ProtectTimeLeft until={paidUntil.getTime()}/>
                  </ProtectValidUntil> : "Sem assinatura Protect"}</p>
                  {canManage && <label className={styles.field}>
                    Plano para {site.name}
                    <select name={"plan:" + site.id} defaultValue="">
                      <option value="">{onboarding && purchasableSites.length === 1 ? "Selecione um plano" : "Deixar fora do pedido"}</option>
                      {Object.entries(protectPlans).map(([key, plan]) =>
                        <option key={key} value={key}>{plan.title} · {protectMoney(plan.cents)}</option>)}
                    </select>
                  </label>}
                </article>;
              })}
            </div>
            {canManage && <button className={styles.primary} type="submit">Preparar pedido</button>}
          </form>
        </> : <p>Cadastre pelo menos um aparelho no aplicativo para escolher o plano deste estabelecimento.</p>}
      </section>}
      {show("install") && installationEnabled && canManage && !!sites.data?.length &&
        <>
          {protectProductionEnabled() && <section className={styles.section}>
            <h2>Instalar no Windows</h2>
            <p>Baixe o instalador no computador conectado à rede dos seus aparelhos. Depois, gere o código para o estabelecimento que você quer proteger.</p>
            <a className={styles.primary} href={protectInstaller.url}>Baixar instalador para Windows · {protectInstaller.version}</a>
          </section>}
          {onboarding && installationBySite.size > 0 && <p role="status" className={styles.notice}>Computador vinculado. Você já pode continuar.</p>}
          <PairingForm key={organizationId} organizationId={organizationId} sites={sites.data} />
        </>}
      {show("install") && canManage && <section className={styles.section}>
        <details open={!onboarding || !sites.data?.length}>
          <summary>Adicionar estabelecimento</summary>
          <form action={createProtectSite} data-protect-editing>
            <input type="hidden" name="organization_id" value={organizationId} />
            <label className={styles.field}>Nome do estabelecimento<input name="name" required maxLength={160} /></label>
            <button className={styles.primary} type="submit">Criar estabelecimento</button>
          </form>
        </details>
      </section>}
      {show("identify") && installationEnabled && <section id="equipamentos" className={styles.section}>
        <h2>Equipamentos e instalações</h2>
        {devices.error || health.error || installations.error || openIncidents.error
          ? <p>Não foi possível consultar as instalações agora.</p>
          : (sites.data ?? []).map(site => {
            const installation = installationBySite.get(site.id);
            const heartbeat = installation ? healthByInstallation.get(installation) : null;
            const heartbeatUntil = heartbeat ? Date.parse(heartbeat.last_sync_at) + 90_000 : 0;
            const fresh = heartbeat && heartbeatUntil > now;
            const paidUntil = Date.parse(activeBySite.get(site.id)?.paid_until ?? "") || 0;
            const active = paidUntil > now;
            const registered = registeredBySite.get(site.id) ?? [];
            const interrupted = active && interruptionsBySite.has(site.id);
            const summary = !installation ? "Computador aguardando vínculo" : !fresh ? "Computador sem comunicação recente"
              : !active ? "Aguardando assinatura ativa" : interrupted ? "Monitoramento interrompido · Confirmando recuperação" : heartbeat.network === "interrupted" ? "Rede interrompida"
                : heartbeat.network === "confirmed" ? "Rede confirmada" : "Verificando a rede";
            return <article className={styles.card} key={site.id}>
              <h3>{site.name}</h3>
              <p><CurrentProtectStatus until={fresh ? (active ? Math.min(heartbeatUntil, paidUntil) : heartbeatUntil) : 0}
                current={summary} stale={installation ? "Computador aguardando atualização" : summary} />{heartbeat && <> · Última comunicação em {stamp.format(new Date(heartbeat.last_sync_at))}</>}</p>
              {!registered.length && <p>Identifique os equipamentos no aplicativo Windows para que apareçam aqui.</p>}
              <ul className={styles.history}>
                {registered.map(device => {
                  const pending = device.revision > device.applied_revision;
                  const current = fresh && active && !interrupted && device.installation_id === installation;
                  const state = current && heartbeat.network === "confirmed" && device.state !== "paused"
                    ? deviceLabels[device.state as keyof typeof deviceLabels]
                    : device.paused_until * 1000 > now && current ? deviceLabels.paused : deviceLabels.unknown;
                  return <li key={device.device_id}>
                    <div>
                      <strong>{device.name}</strong>{device.operator && <> · {device.operator}</>} · <CurrentProtectStatus
                        until={current ? Math.min(heartbeatUntil, paidUntil, state === deviceLabels.paused ? device.paused_until * 1000 : Infinity) : 0}
                        current={state} stale={active ? deviceLabels.unknown : "Aguardando ativação"} />
                      {device.last_detection && <p>Última detecção registrada em {stamp.format(new Date(device.last_detection * 1000))}</p>}
                      {pending && <p>Alteração aguardando confirmação do computador.</p>}
                    </div>
                    {!onboarding && canManage && device.installation_id === installation && <form action={updateProtectDevice} data-protect-editing>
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
      </section>}
      {show("identify") && <section className={styles.section}>
        <h2>Opções de identificação no aplicativo</h2>
        {hasRegisteredEquipment && <p>Você já pode contratar. Se quiser experimentar a detecção, escolha <strong>Testar proteção</strong> no aplicativo Windows.</p>}
        <div className={styles.grid}>
          <article className={styles.card}>
            <h3>Identificar automaticamente</h3>
            <p>Confira o fabricante sugerido e selecione os aparelhos que você reconhece.</p>
          </article>
          <article className={styles.card}>
            <h3>Identificar por desconexão</h3>
            <p>Desconecte e reconecte um ou vários aparelhos quando o assistente pedir.</p>
          </article>
        </div>
      </section>}
      {!onboarding && canStartCameras && <section className={styles.section}>
        <h2>Adicionar monitoramento por câmeras</h2>
        <p>Use a mesma conta e os estabelecimentos que você já cadastrou.</p>
        <form action={startProtectCameraSetup}>
          <button className={styles.primary}>Conhecer o monitoramento por câmeras</button>
        </form>
      </section>}
      {show("alerts") && installationEnabled && alertSite && alerts && <section id="avisos-protect" className={styles.section}>
        <h2>Avisos do Protect</h2>
        <form action="/protect/central">
          {onboarding && <input type="hidden" name="step" value="alerts" />}
          <label className={styles.field}>Estabelecimento
            <select name="site" defaultValue={alertSite.id} key={alertSite.id}>
              {(sites.data ?? []).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </select>
          </label>
          <button className={styles.secondary} type="submit">Exibir local</button>
        </form>
        {alertNotice && !(onboarding && query.notice?.startsWith("alerts_rate_limited")) && <p role="status" className={styles.notice}>{alertNotice}</p>}
        <p>Primeiro autorize o navegador ou confirme o celular. Depois, escolha os canais para este local. A contratação não depende de testes de envio.</p>
        <div className={`${styles.grid} ${styles.alertSetup}`}>
          {enabledAlertChannels.includes("push") && <AvisosPushPanel protect />}
          {!!phoneChannels.length && <AvisosPhonePanel protectChannels={phoneChannels} />}
        </div>
        <div className={styles.grid}>
          {protectAlertChannels.options.map(channel => {
            const enabled = alerts[0].data?.some(item => item.channel === channel);
            const title = { push: "Neste aparelho", sms: "SMS", whatsapp: "WhatsApp" }[channel];
            const available = enabledAlertChannels.includes(channel);
            return <form key={channel} action={manageProtectNotification} className={styles.card}>
              <h3>{title}</h3><p>{available ? (enabled ? "Ativado" : "Desativado") : "Temporariamente indisponível"} · {channel === "push" ? "Sem débito" : "1 crédito reservado por envio"}</p>
              <input type="hidden" name="organization_id" value={organizationId} />
              <input type="hidden" name="site_id" value={alertSite.id} />
              <input type="hidden" name="channel" value={channel} />
              {onboarding && <input type="hidden" name="onboarding" value="1" />}
              <button className={styles.primary} name="operation" value={enabled ? "disable" : "enable"} disabled={!enabled && !available}>{enabled ? "Desativar" : "Ativar"}</button>{" "}
              {Date.parse(activeBySite.get(alertSite.id)?.paid_until ?? "") > now && <button className={styles.secondary} name="operation" value="test" disabled={!enabled || !available}>Testar {title}</button>}
            </form>;
          })}
        </div>
        {!onboarding && (alerts[3].error ? <p>Saldo temporariamente indisponível.</p> : <p><strong>{alerts[3].data ?? 0} créditos disponíveis</strong> para SMS e WhatsApp. A franquia de 90 créditos é renovada no início de cada mês com a assinatura ativa. Uma recusa do provedor libera o crédito.</p>)}
        {canManage && enabledAlertChannels.some(channel => channel !== "push") && !!alerts[4]?.data?.length && Date.parse(activeBySite.get(alertSite.id)?.paid_until ?? "") > now && <form action={buyProtectNotificationCredits}>
          <input name="organization_id" type="hidden" value={organizationId} />
          <input name="site_id" type="hidden" value={alertSite.id} />
          <input name="request_id" type="hidden" value={randomUUID()} />
          <label className={styles.field}>Pacote de créditos
            <select name="pack">{alerts[4].data.map(pack => <option key={pack.code} value={pack.code}>
              {pack.configuration.interactions} créditos · {protectMoney(pack.amount_cents)}
            </option>)}</select>
          </label>
          <button type="submit">Comprar créditos por Pix</button>
        </form>}
        {!onboarding && <>
        <h3>Acontecimentos recentes</h3>
        <ul className={styles.history}>
          {[...direct?.data && !alerts[1].data?.some(item => item.id === direct.data?.id) ? [direct.data] : [], ...(alerts[1].data ?? [])].map(item =>
            <li key={item.id} id={"acontecimento-" + item.id}>{item.kind === "absent" ? "Ausência confirmada" : "Conexão restabelecida"} · {item.device_name} · {stamp.format(new Date(item.observed_at))}</li>
          )}
        </ul>
        <h3>Interrupções de monitoramento</h3>
        <Link href={"/dashboard/avisos/relatorios?" + new URLSearchParams({org:organizationId,site:alertSite.id})}>Ver relatório diário deste local</Link>
        <ul className={styles.history}>
          {[...(incident?.data&&!alerts[5].data?.some(item=>item.id===incident.data?.id)?[incident.data]:[]),...(alerts[5].data??[])].map(item=>
            <li key={item.id} id={"incidente-"+item.id}>
              {item.cause==="network"?"Falha da rede":"Computador sem comunicação"} · {stamp.format(new Date(item.started_at))}
              {item.ended_at ? " · " + (item.closure==="restored"?"Restabelecido em ":"Encerrado em ") + stamp.format(new Date(item.ended_at)) : " · Em aberto"}
            </li>
          )}
        </ul>
        </>}
        <h3>Envios recentes</h3>
        <ul className={styles.history}>{(alerts[2].data ?? []).map(item => <li key={item.id}>
          {item.channel === "push" ? "Push" : item.channel === "sms" ? "SMS" : "WhatsApp"} · {item.occurrence_id ? "Acontecimento" : item.incident_stage === "interrupted" ? "Interrupção" : item.incident_stage === "restored" ? "Restabelecimento" : "Teste"} · {{
            pending: "Na fila", sending: "Enviando", accepted: "Aceito pelo provedor", rejected: "Recusado pelo provedor",
            unknown: "Envio sem confirmação do provedor", skipped: "Envio não realizado",
          }[item.state as "pending" | "sending" | "accepted" | "rejected" | "unknown" | "skipped"]} · {stamp.format(new Date(item.created_at))}
        </li>)}</ul>
      </section>}
      {!onboarding && history.data?.length ? <section className={styles.section}>
        <h2>Pedidos recentes</h2>
        <ul className={styles.history}>
          {history.data.map(item => <li key={item.id}>
            <Link href={"/protect/central?order=" + item.id}>{item.purpose === "credits" ? "Créditos" : "Assinatura"} · {protectMoney(item.amount_cents)}</Link>
            <span>{item.paid_at ? "Pago" : "Aguardando pagamento"}</span>
            <time dateTime={item.created_at}>{new Intl.DateTimeFormat("pt-BR", {
              dateStyle: "short", timeZone: "America/Sao_Paulo",
            }).format(new Date(item.created_at))}</time>
          </li>)}
        </ul>
      </section> : null}
      {onboarding && <footer className={styles.wizardActions}>
        {stepIndex > 0 && <Link href={stepHref(optionalAlerts ? 2 : stepIndex - 1)}>Voltar</Link>}
        {step.key === "install" && installationBySite.size > 0 &&
          <Link className={styles.primary} href={stepHref(1)}>Continuar para aparelhos</Link>}
        {!optionalAlerts && step.key === "identify" && hasRegisteredEquipment &&
          <Link className={styles.primary} href={stepHref(2)}>Continuar para ativação</Link>}
        {optionalAlerts &&
          <Link className={styles.primary} href={stepHref(2)}>Continuar para ativação</Link>}
      </footer>}
      </div>
    </main>
    </LiveInventory>
  );
}
