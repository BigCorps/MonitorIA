import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getAvisosWorkspace, type AvisoRuleRow } from "@/src/avisos/rules-data";
import { createClient } from "@/src/lib/supabase/server";
import { getStandardOnboardingState } from "@/src/lib/standard-onboarding-state";
import { AVISO_KINDS, channelLabel, getAvisoKind } from "@/src/avisos/rule-catalog";
import { DashboardSidebar } from "../dashboard-sidebar";
import { AvisosPushPanel } from "./push-panel";
import { selectAvisoOrganizationAction } from "./actions";
import { AvisosActionForm } from "./avisos-action-form";
import styles from "./avisos.module.css";

export const metadata = { title: "Avisos", robots: { index: false, follow: false, noarchive: true } };
export const dynamic = "force-dynamic";

function localDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle:"short", timeStyle:"short", timeZone:"America/Sao_Paulo" }).format(new Date(value));
}
function ruleEditor(input: {
  id?:string; rule?:AvisoRuleRow; cameras:{id:string;name:string}[]; disabled:boolean;
}) {
  const {id,rule,cameras,disabled}=input;
  return <AvisosActionForm kind="rule" className={styles.ruleForm}>
    {id?<input type="hidden" name="id" value={id}/>:null}
    <fieldset disabled={disabled} className={styles.formFieldset}>
      <div className={styles.formGrid}>
        <label className={styles.field}><span>Nome do aviso</span>
          <input name="name" maxLength={100} minLength={3} required defaultValue={rule?.name??""} placeholder="Ex.: Movimento na entrada"/>
        </label>
        <label className={styles.field}><span>Quero saber quando...</span>
          <select name="alertCode" defaultValue={rule?.alert_code??"restricted_access"} required>
            {AVISO_KINDS.map(kind=><option key={kind.code} value={kind.code}>{kind.label}</option>)}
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
            <option value="push">Push · gratuito</option>
            <option value="sms">SMS · 1 crédito por envio</option>
            <option value="whatsapp">WhatsApp · 1 crédito por envio</option>
          </select>
        </label>
        <label className={styles.field}><span>Intervalo mínimo (minutos)</span>
          <input name="cooldownMinutes" type="number" min="5" max="1440" step="1" defaultValue={rule?.cooldown_minutes??30} required/>
        </label>
        <label className={styles.field}><span>Máximo de avisos por dia</span>
          <input name="dailyLimit" type="number" min="1" max="30" step="1" defaultValue={rule?.daily_limit??3} required/>
        </label>
        <label className={styles.field}><span>Limite de créditos por mês</span>
          <input name="monthlyCreditLimit" type="number" min="0" max="10000" step="1" defaultValue={rule?.monthly_credit_limit??0} required/>
          <small>Use 0 para Push; para SMS/WhatsApp, pelo menos 1.</small>
        </label>
      </div>
      <p className={styles.hint}>Um canal por aviso. SMS e WhatsApp exigirão destinatário e consentimento verificados antes da ativação. Esta fase salva somente rascunhos.</p>
      <div className={styles.ruleActions}>
        <button type="submit">{id?"Salvar alterações":"Salvar novo aviso"}</button>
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
        <p>Esta conta participa de mais de uma empresa. Os avisos aguardam a seleção de uma organização ativa validada, para não misturar câmeras, créditos e destinatários.</p></div>
      </header><section className={styles.notice} role="status">
        <strong>Configuração indisponível nesta conta por enquanto</strong>
        <p>Nenhuma regra foi alterada e nenhuma notificação será enviada. Escolha explicitamente a empresa para esta sessão.</p>
        {membership.data?.map(m=><form action={selectAvisoOrganizationAction} key={m.organization_id}>
          <input type="hidden" name="organizationId" value={m.organization_id}/>
          <button type="submit">Selecionar empresa {m.organization_id.slice(0,8)}</button>
        </form>)}
      </section></section>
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
  return <main className="dashboard-shell">
    <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="avisos" />
    <section className={`dashboard-content ${styles.avisosScope}`}>
      <header className="dashboard-header">
        <div>
          <span className="dashboard-eyebrow">AVISOS · SUA OPERAÇÃO</span>
          <h1>Receba apenas o que importa</h1>
          <p>Escolha acontecimentos, câmeras e limites. Push é gratuito; SMS ou WhatsApp usam um crédito por mensagem.</p>
        </div>
        {canVisitCreditsAndAlerts?<Link href="/dashboard/assistant-credits" className="panel-secondary-action">Adicionar créditos</Link>:<span className={styles.hint}>Recargas após a contratação</span>}
      </header>

      <section className={styles.overview} aria-label="Resumo dos avisos">
        <article><span>Créditos da Pesquisa IA</span><strong>{!workspace.balance.available?"Indisponível":workspace.balance.unlimited?"Sem limite":(workspace.balance.remaining??0).toLocaleString("pt-BR")}</strong><small>Saldo compartilhado com perguntas e futuros envios pagos</small></article>
        <article><span>Regras configuradas</span><strong>{workspace.rules.length}</strong><small>Rascunhos e regras pausadas</small></article>
        <article><span>Registros no histórico</span><strong>{workspace.history.length}</strong><small>Envios seguem bloqueados nesta fase</small></article>
      </section>
      {!workspace.schemaReady?<section className={styles.notice} role="status"><strong>Configuração aguardando ativação</strong><p>A estrutura da nova central já está preparada. As regras poderão ser salvas depois da validação e aplicação controlada do banco, sem ativar notificações.</p></section>:
        !workspace.configurationEnabled?<section className={styles.notice} role="status"><strong>Ambiente em homologação</strong><p>A estrutura de regras está pronta, mas a criação permanece bloqueada até a autorização de configuração. Nenhuma mensagem será enviada.</p></section>:null}

      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>PERSONALIZE</span><h2>Crie seus avisos</h2><p>Escolha entre os acontecimentos que o MonitorIA já reconhece. Sem consultas adicionais de IA para cada ocorrência.</p></div></div>
        {!canManage?<p className={styles.hint}>Somente o proprietário ou administradores podem modificar regras; você pode acompanhar os registros.</p>:null}
        {ruleEditor({cameras:workspace.cameras,disabled:!canConfigure})}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>SUAS REGRAS</span><h2>Meus avisos</h2></div><span>{workspace.rules.length} cadastrados</span></div>
        {workspace.rules.length?<div className={styles.ruleList}>{workspace.rules.map(rule=><article key={rule.id} className={styles.ruleItem}>
          <div className={styles.ruleHeader}><div><strong>{rule.name}</strong><small>{getAvisoKind(rule.alert_code)?.label??"Acontecimento"} · {rule.camera_scope==="all"?"Todas as câmeras":rule.camera_id?cameraName.get(rule.camera_id)??"Câmera selecionada":"Câmera removida — aviso pausado"}</small></div><span className={styles.pill}>{rule.status==="paused"?"Pausado":"Rascunho"}</span></div>
          <p>{channelLabel(rule.channel)} · máximo {rule.daily_limit}/dia · intervalo {rule.cooldown_minutes} min {rule.channel!=="push"?`· teto ${rule.monthly_credit_limit} créditos/mês`:""}</p>
          <div className={styles.ruleActions}>
            <details><summary>Editar configuração</summary>{ruleEditor({id:rule.id,rule,cameras:workspace.cameras,disabled:!canConfigure})}</details>
            {canConfigure?<AvisosActionForm kind="manage" confirmDelete>
              <input type="hidden" name="id" value={rule.id}/>
              <button type="submit" name="operation" value={rule.status==="paused"?"draft":"pause"} className={styles.secondary}>{rule.status==="paused"?"Voltar a rascunho":"Pausar"}</button>
              <button type="submit" name="operation" value="delete" className={styles.danger}>Excluir</button>
            </AvisosActionForm>:null}
          </div>
        </article>)}</div>:<p className={styles.empty}>Nenhum aviso configurado ainda. Você poderá criar o primeiro após a homologação da estrutura de dados.</p>}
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
            {workspace.history.map(d=><tr key={d.id}><td>{localDate(d.created_at)}</td><td>{ruleName.get(d.rule_id??"")??"Aviso anterior"}</td><td>{channelLabel(d.channel)}</td><td>{({"matched":"Identificado","blocked":"Bloqueado","pending":"Aguardando","sending":"Enviando","accepted":"Aceito","delivered":"Entregue","failed":"Falhou","manual_review":"Em conferência","refunded":"Estornado"} as Record<string,string>)[d.status]??"Em processamento"}</td><td>{d.credit_usage_event_id?"Vinculado":"Não debitado"}</td></tr>)}
          </tbody></table>
        </div>:<p className={styles.empty}>Ainda não há envios registrados. Eventos internos continuarão disponíveis nas áreas de Monitoramento e Alertas.</p>}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>CONTROLE DE GASTOS</span><h2>Orçamento mensal dos avisos</h2>
        <p>Defina o máximo de créditos que todos os avisos pagos desta empresa poderão utilizar juntos. Zero significa que nenhum aviso pago está autorizado.</p></div></div>
        <AvisosActionForm kind="limits" className={styles.ruleForm}>
          <fieldset disabled={!canConfigure} className={styles.formFieldset}>
            <div className={styles.formGrid}>
              <label className={styles.field}><span>Teto mensal · SMS e WhatsApp (créditos)</span>
                <input name="monthlyCreditCap" type="number" min="0" max="10000" step="1" required
                  defaultValue={workspace.spendingLimits.monthlyCreditCap}/>
              </label>
              <label className={styles.field}><span>Máximo diário de mensagens pagas</span>
                <input name="dailyPaidMessageCap" type="number" min="0" max="100" step="1" required
                  defaultValue={workspace.spendingLimits.dailyPaidMessageCap}/>
              </label>
            </div>
            <p className={styles.hint}>O limite da empresa prevalece sobre o limite de cada regra. Não autoriza envios nesta fase.</p>
            <div className={styles.ruleActions}><button type="submit">Salvar limites</button></div>
          </fieldset>
        </AvisosActionForm>
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span className={styles.eyebrow}>SALDO COMPARTILHADO</span><h2>Créditos e recargas</h2></div></div>
        <p>As futuras mensagens por SMS ou WhatsApp usarão um crédito cada. Push continuará gratuito. Limites diários e mensais impedem gastos inesperados.</p>
        {canVisitCreditsAndAlerts?<Link href="/dashboard/assistant-credits" className={styles.creditLink}>Consultar saldo e comprar mais créditos por Pix →</Link>:<p>As recargas ficam disponíveis após concluir a contratação do MonitorIA.</p>}
      </section>
      <AvisosPushPanel/>
    </section>
  </main>;
}
