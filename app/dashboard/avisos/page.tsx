import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { candidateNotices } from "@/src/billing/preview-entitlements";
import { formatBrl } from "@/src/billing/pricing";
import { getAvisosWorkspace, type AvisoRuleRow } from "@/src/avisos/rules-data";
import { createClient } from "@/src/lib/supabase/server";
import { useVipMosaicRc7Onboarding } from "@/src/lib/vip-mosaic-onboarding-settings";
import { getStandardOnboardingState } from "@/src/lib/standard-onboarding-state";
import { AVISO_KINDS, channelLabel, getAvisoKind } from "@/src/avisos/rule-catalog";
import { DashboardSidebar } from "../dashboard-sidebar";
import { AvisosPushPanel } from "./push-panel";
import { AvisosPhonePanel } from "./phone-panel";
import { avisosBalanceDisplay } from "@/src/avisos/balance-display";
import { selectAvisoOrganizationAction } from "./actions";
import { AvisosActionForm } from "./avisos-action-form";
import styles from "./avisos.module.css";

export const metadata = { title: "Avisos", robots: { index: false, follow: false, noarchive: true } };
export const dynamic = "force-dynamic";

function localDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle:"short", timeStyle:"short", timeZone:"America/Sao_Paulo" }).format(new Date(value));
}
function ruleEditor(input: {
  id?:string; rule?:AvisoRuleRow; cameras:{id:string;name:string}[]; disabled:boolean; mosaic?:boolean;
}) {
  const {id,rule,cameras,disabled,mosaic}=input;
  return <AvisosActionForm kind="rule" className={styles.ruleForm}>
    {id?<input type="hidden" name="id" value={id}/>:null}
    <fieldset disabled={disabled} className={styles.formFieldset}>
      <div className={styles.formGrid}>
        <label className={styles.field}><span>Nome do aviso</span>
          <input name="name" maxLength={100} minLength={3} required defaultValue={rule?.name??""} placeholder="Ex.: Movimento na entrada"/>
        </label>
        <label className={styles.field}><span>Quero saber quando...</span>
          <select name="alertCode" defaultValue={rule?.alert_code??"restricted_access"} required>
            {AVISO_KINDS.filter(kind=>kind.code!=="vip_mosaic_recovered"||mosaic||rule?.alert_code===kind.code).map(kind=><option key={kind.code} value={kind.code}>{kind.label}</option>)}
          </select>
        </label>
        <label className={styles.field}><span>Câmera</span>
          <select name="cameraId" required defaultValue={rule ? (rule.camera_scope==="camera" ? rule.camera_id??"removed" : "all") : "all"}>
            {rule?.camera_scope==="camera"&&!rule.camera_id?<option value="removed" disabled>Câmera removida — escolha outra</option>:null}
            <option value="all">Todas as câmeras</option>
            {cameras.map(camera=><option key={camera.id} value={camera.id}>{camera.name}</option>)}
          </select>
        </label>
        <label className={styles.field}><span>Canal de entrega</span>
          <select name="channel" defaultValue={rule?.channel??"push"}>
            <option value="push">Notificações nos aparelhos · grátis</option>
            <option value="sms">SMS · 1 crédito por envio</option>
            <option value="whatsapp">WhatsApp · 1 crédito por envio</option>
          </select>
        </label>
        <label className={styles.field}><span>Intervalo entre acontecimentos similares (0 = sem espera)</span>
          <input name="cooldownMinutes" type="number" min="0" max="1440" step="1" defaultValue={rule?.cooldown_minutes??30} required/>
        </label>
        <label className={styles.field}><span>Máximo de avisos por dia (0 = sem limite)</span>
          <input name="dailyLimit" type="number" min="0" max="1000000" step="1" defaultValue={rule?.daily_limit??0} required/>
          <small>0 permite todos os avisos válidos. Proteções contra duplicidades continuam ativas.</small>
        </label>
        <input type="hidden" name="monthlyCreditLimit" value="0"/>
      </div>
      <p className={styles.hint}>Ao criar, você autoriza o recebimento deste aviso no canal escolhido. Se seu Push ou celular já estiver confirmado, o aviso ficará ativo automaticamente. WhatsApp e SMS usam 1 crédito por mensagem aceita. Para avisos de possível criança a cada novo acontecimento, escolha intervalo 0; os limites de créditos e envios continuam valendo. A classificação é aproximada e exige revisão humana.</p>
      <p className={styles.hint}><strong>Possível diferença no caixa (PDV):</strong> disponível por notificação no aparelho (grátis), WhatsApp ou SMS (1 crédito por mensagem, com celular confirmado). Você recebe um aviso quando uma nova venda, registrada depois da ativação, tiver mais possíveis produtos nas imagens do que unidades registradas no caixa. No aparelho, o aviso informa o caixa, o horário, as unidades registradas e a estimativa visual; no WhatsApp e no SMS, informa a câmera, o caixa e o horário da venda, e os detalhes ficam no painel. Todos trazem link para a venda e o vídeo. É uma estimativa para revisão e não comprova diferença. Cada venda gera no máximo um aviso e nenhuma análise adicional de IA é feita.</p>
      <div className={styles.ruleActions}>
        <button type="submit">{id?"Salvar alterações":"Criar aviso e ativar"}</button>
      </div>
    </fieldset>
  </AvisosActionForm>;
}

export default async function AvisosPage() {
  const user = await requireAuthenticatedUser();
  let organization: {id:string;name:string;role:string}|null=null;
  // Single membership is unambiguous; otherwise require a server-validated
  // session selection. No first-organization lookup authorizes this workspace.
  const supabase = await createClient();
  const membership = await supabase.from("organization_members")
    .select("organization_id,role").eq("user_id",user.id).limit(101);
  if (membership.error) throw Error("avisos_organization_check_unavailable");
  if (!membership.data?.length) redirect("/onboarding");
  const context = membership.data && membership.data.length>1 ? await supabase.rpc("aviso_select_organization") : null;
  const selected = membership.data?.length===1 ? membership.data[0] : membership.data?.find(m=>m.organization_id===context?.data);
  if (selected) {
    const org = await supabase.from("organizations").select("id,name").eq("id",selected.organization_id).maybeSingle();
    if (org.error || !org.data) throw Error("avisos_organization_check_unavailable");
    organization = {...org.data,role:selected.role};
  }
  if (!selected || !organization) {
    return <main className="dashboard-shell">
      <DashboardSidebar organizationName="Selecione sua empresa" userEmail={user.email} active="avisos" />
      <section className={`dashboard-content ${styles.avisosScope}`}><header className="dashboard-header">
        <div><span className="dashboard-eyebrow">AVISOS</span><h1>Selecione sua organização</h1>
        <p>Escolha a empresa que deseja configurar.</p></div>
      </header><section className={styles.notice} role="status">
        <strong>Selecione uma empresa para continuar</strong>
        <p>Suas configurações de avisos são separadas para cada empresa.</p>
        {membership.data?.map(m=><form action={selectAvisoOrganizationAction} key={m.organization_id}>
          <input type="hidden" name="organizationId" value={m.organization_id}/>
          <button type="submit">Selecionar empresa {m.organization_id.slice(0,8)}</button>
        </form>)}
      </section></section>
    </main>;
  }
  const offer = candidateNotices(organization.id, user.email);
  if (offer && !offer.included) {
    return <main className="dashboard-shell">
      <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="avisos" />
      <section className={`dashboard-content ${styles.avisosScope}`}>
        <header className="dashboard-header"><div><h1>Avisos inteligentes</h1>
          <p>Escolha os acontecimentos que merecem sua atenção e receba um aviso.</p></div></header>
        <section className={styles.card}>
          <h2>{formatBrl(offer.recurringCents)} por mês</h2>
          <p>Prévia do adicional para Econômico e Equilibrado. O plano Detalhado inclui Avisos.</p>
          <Link href="/contato" className="panel-secondary-action">Solicitar contratação</Link>{" "}
          <Link href="/dashboard/relatorios" className="panel-secondary-action">Abrir relatórios</Link>
        </section>
      </section>
    </main>;
  }
  const [workspace,onboarding]=await Promise.all([
    getAvisosWorkspace(organization.id),getStandardOnboardingState(organization.id),
  ]);
  const canVisitCreditsAndAlerts=!onboarding.required;
  const canManage = ["owner","admin"].includes(organization.role);
  // Draft configuration never requires or reserves Pesquisa IA credits.
  const canConfigure = workspace.configurationEnabled && canManage;
  const cameraName = new Map(workspace.cameras.map(c=>[c.id,c.name]));
  const ruleName = new Map(workspace.rules.map(r=>[r.id,r.name]));
  const balanceView = avisosBalanceDisplay(workspace.balance);
  return <main className="dashboard-shell">
    <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="avisos" />
    <section className={`dashboard-content ${styles.avisosScope}`}>
      <header className="dashboard-header">
        <div>
          <span className="dashboard-eyebrow">AVISOS · SUA OPERAÇÃO</span>
          <h1>Receba apenas o que importa</h1>
          <p>Escolha acontecimentos, câmeras e limites. As notificações no aparelho são gratuitas. SMS e WhatsApp usam um crédito por mensagem recebida pelo serviço.</p>
        </div>
        {canVisitCreditsAndAlerts?<Link href="/dashboard/assistant-credits" className="panel-secondary-action">Adicionar créditos</Link>:<span className={styles.hint}>Recargas após a contratação</span>}
      </header>

      <nav aria-label="Avisos e relatórios" className={styles.ruleActions}><Link href="/dashboard/avisos" aria-current="page" className="panel-secondary-action">Avisos</Link><Link href="/dashboard/relatorios" className="panel-secondary-action">Relatórios</Link></nav>
      <AvisosPushPanel pilotReady={workspace.pilotReady}/>
      <AvisosPhonePanel/>

      <section className={styles.overview} aria-label="Resumo dos avisos">
        <article><span>{balanceView.label}</span><strong>{balanceView.value}</strong><small>{balanceView.detail}</small></article>
        <article><span>Regras configuradas</span><strong>{workspace.rules.length}</strong><small>Suas preferências salvas</small></article>
        <article><span>Registros de avisos</span><strong>{workspace.history.length}</strong><small>{workspace.history.length?"Acontecimentos e resultados registrados; nem todos representam entregas.":"Nenhum aviso processado ainda"}</small></article>
      </section>
      {!workspace.schemaReady?<section className={styles.notice} role="status"><strong>Avisos temporariamente indisponíveis</strong><p>Não foi possível carregar suas configurações. Tente novamente mais tarde.</p></section>:
        !workspace.configurationEnabled?<section className={styles.notice} role="status"><strong>Configuração temporariamente indisponível</strong><p>Você poderá configurar seus avisos em breve.</p></section>:null}

      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>PERSONALIZE</span><h2>Crie seu aviso</h2><p>Escolha o acontecimento e como deseja receber. Ao salvar, configuramos automaticamente seu recebimento quando o canal já estiver autorizado.</p></div></div>
        {!canManage?<p className={styles.hint}>Somente o proprietário ou administradores podem modificar regras; você pode acompanhar os registros.</p>:null}
        {ruleEditor({mosaic:useVipMosaicRc7Onboarding(organization.id),cameras:workspace.cameras,disabled:!canConfigure})}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>SUAS REGRAS</span><h2>Meus avisos</h2></div><span>{workspace.rules.length} cadastrados</span></div>
        {workspace.rules.length?<div className={styles.ruleList}>{workspace.rules.map(rule=><article key={rule.id} className={styles.ruleItem}>
          <div className={styles.ruleHeader}><div><strong>{rule.name}</strong><small>{getAvisoKind(rule.alert_code)?.label??"Acontecimento"} · {rule.camera_scope==="all"?"Todas as câmeras":rule.camera_id?cameraName.get(rule.camera_id)??"Câmera selecionada":"Câmera removida — aviso pausado"}</small></div><span className={styles.pill}>{rule.status==="active"?"Ativo":rule.status==="paused"?"Pausado":"Aguardando ativação"}</span></div>
          <p>{channelLabel(rule.channel)} · {rule.daily_limit===0?"sem teto diário":`máximo ${rule.daily_limit}/dia`} · {(rule.alert_code==="probable_child" && (rule.channel==="push" || rule.cooldown_minutes===0)) || (rule.alert_code==="pdv_item_difference" && rule.cooldown_minutes===0)?(rule.alert_code==="pdv_item_difference"?"por nova venda elegível":"por novo acontecimento elegível"):`intervalo ${rule.cooldown_minutes} min`}</p>
          <div className={styles.ruleActions}>
            <details className={styles.ruleSettings}>
              <summary>Gerenciar recebimento, editar ou desativar</summary>
              <div className={styles.ruleSettingsBody}>
            {workspace.recipientSelectionAvailable?<AvisosActionForm kind="recipient">
              <input type="hidden" name="ruleId" value={rule.id}/>
              <button type="submit" name="recipientChoice"
                value={workspace.selfRecipientRuleIds.includes(rule.id)?"no":"yes"}
                className={styles.secondary}>
                {workspace.selfRecipientRuleIds.includes(rule.id)
                  ?"Recebimento autorizado · cancelar"
                  :rule.channel==="push"?"Receber este aviso nos aparelhos":rule.channel==="sms"?"Receber este aviso por SMS":"Receber este aviso por WhatsApp"}
              </button>
            </AvisosActionForm>:null}
            <details><summary>Editar configuração</summary>{ruleEditor({mosaic:useVipMosaicRc7Onboarding(organization.id),id:rule.id,rule,cameras:workspace.cameras,disabled:!canConfigure})}</details>
            {canConfigure?<AvisosActionForm kind="manage" confirmDelete>
              <input type="hidden" name="id" value={rule.id}/>
              {workspace.pilotReady && rule.status!=="active"?<button type="submit" name="operation" value="activate" className={styles.secondary}>Concluir ativação</button>:null}
              <button type="submit" name="operation" value={rule.status==="paused"?"draft":"pause"} className={styles.secondary}>{rule.status==="paused"?"Voltar a rascunho":"Pausar"}</button>
              <button type="submit" name="operation" value="delete" className={styles.danger}>Excluir</button>
            </AvisosActionForm>:null}
              </div>
            </details>
          </div>
        </article>)}</div>:<p className={styles.empty}>Você ainda não criou avisos. Use o formulário acima para começar.</p>}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>ACONTECIMENTOS IDENTIFICADOS</span>
          <h2>O que pode virar um aviso</h2>
          <p>Ocorrências reais identificadas nos últimos sete dias. Esta lista não representa mensagens enviadas e não consome créditos.</p>
        </div>{canVisitCreditsAndAlerts?<Link href="/dashboard/operations" className={styles.creditLink}>Ver alertas</Link>:null}</div>
        {!workspace.recentActivityAvailable?<p className={styles.empty}>A consulta de acontecimentos está indisponível no momento. Seus registros não foram alterados.</p>:workspace.recentCandidates.length?<div className={styles.recentList}>
          {workspace.recentCandidates.map(candidate=><article key={candidate.source+candidate.id} className={styles.recentItem}>
            <div><strong>{getAvisoKind(candidate.code)?.label??"Acontecimento"}</strong>
              <small>{candidate.cameraId?cameraName.get(candidate.cameraId)??"Câmera vinculada":"Operação geral"} · {localDate(candidate.happenedAt)}</small></div>
            <span className={styles.pill}>{candidate.source==="intelligent"?"Inteligência":"Operação"}</span>
          </article>)}
        </div>:<p className={styles.empty}>Nenhuma ocorrência compatível com os tipos de aviso nos últimos sete dias. Isso não indica falha das câmeras.</p>}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>ACOMPANHAMENTO</span><h2>Histórico de avisos</h2></div><span>Últimos 100</span></div>
        {workspace.history.length?<div className={styles.historyTable}>
          <table><thead><tr><th>Data</th><th>Aviso</th><th>Canal</th><th>Situação</th><th>Crédito</th></tr></thead><tbody>
            {workspace.history.map(d=><tr key={d.id}><td>{localDate(d.created_at)}</td><td>{ruleName.get(d.rule_id??"")??"Aviso anterior"}{d.recipient_user_id===user.id && (d.status==="accepted" || d.status==="delivered")?<div><Link href={"/avisos/e/"+d.evidence_receipt_id}>Ver evidência</Link></div>:null}</td><td>{channelLabel(d.channel)}</td><td>{({"matched":"Identificado","blocked":"Bloqueado","pending":"Aguardando","sending":"Enviando","accepted":"Aceito","delivered":"Entregue","failed":"Falhou","manual_review":"Em conferência","refunded":"Estornado"} as Record<string,string>)[d.status]??"Em processamento"}</td><td>{d.credit_usage_event_id?"Vinculado":"Não debitado"}</td></tr>)}
          </tbody></table>
        </div>:<p className={styles.empty}>Seus avisos recebidos aparecerão aqui.</p>}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>SALDO COMPARTILHADO</span><h2>Créditos e recargas</h2></div></div>
        <p>SMS e WhatsApp utilizam os créditos contratados; as notificações no aparelho são gratuitas. Cada regra pode ter seu próprio limite diário ou funcionar sem teto. Envios duplicados e indevidos continuam bloqueados.</p>
        {canVisitCreditsAndAlerts?<Link href="/dashboard/assistant-credits" className={styles.creditLink}>Consultar saldo e comprar mais créditos por Pix →</Link>:<p>As recargas ficam disponíveis após concluir a contratação da MonitorIA.</p>}
      </section>
    </section>
  </main>;
}

