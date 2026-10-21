import { ServiceTarget } from "@/src/customer-service/target";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { privacyKit,privacySchema } from "@/src/customer-service/policy";
import { appConfig } from "@/src/lib/app-config";
import { cameraHealthStatusLabel,cameraHealthIssueLabel } from "@/src/lib/camera-health-labels";
import { DashboardSidebar } from "../dashboard-sidebar";
import { DashboardSectionTabs } from "../dashboard-section-tabs";
import { savePreferences,savePrivacy,prepareReports,installationAction } from "./actions";
import { Submit,Download,Print } from "./buttons";
import styles from "./service.module.css";
export const dynamic="force-dynamic";
export const metadata={title:"Entregas e acompanhamento",robots:{index:false,follow:false}};
const date=(s:unknown)=>typeof s==="string"&&Number.isFinite(Date.parse(s))?new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"}).format(new Date(s)):"Não verificado";
const messages:Record<string,string>={saved:"Dados salvos. Os envios dependem da autorização do WhatsApp e da disponibilidade de cada entrega.",phone:"Confirme primeiro seu telefone em Avisos. Depois autorize aqui os lembretes desejados.",privacy:"Preencha todos os campos do kit antes de gerar os materiais.",report:"Não foi possível atualizar o relatório agora. Seus dados foram preservados; tente novamente.",error:"Não foi possível salvar agora. Tente novamente.",checklist:"Confira os materiais e confirme o checklist antes de concluir.",unavailable:"Esta função está em preparação."};
export default async function Page({searchParams}:{searchParams:Promise<{result?:string;report?:string}>}){
 const user=await requireAuthenticatedUser(),org=await getCurrentOrganization(user.id);
 const query=await searchParams;
 const target=await ServiceTarget({id:query.report,kind:"report",currentOrg:org?.id??null,userId:user.id});
 if(target)return target;
 if(!org)redirect("/onboarding");
 if(!["owner","admin"].includes(org.role))redirect("/dashboard");
 const enabled=process.env.MONITORIA_CUSTOMER_SERVICE_ENABLED==="true";
 const db=await createClient();
 const [pr,rr,ir,nr]=enabled?await Promise.all([
 db.from("customer_service_preferences").select("billing_enabled,deliveries_enabled,contact_name").eq("organization_id",org.id).eq("user_id",user.id).maybeSingle(),
 db.from("customer_service_reports").select("id,kind,payload,period_start,period_end,created_at").eq("organization_id",org.id).order("created_at"),
 db.from("customer_service_installations").select("mode,completed_at,privacy_details").eq("organization_id",org.id).maybeSingle(),
 db.from("customer_service_notifications").select("id,kind,status,created_at,attempted_at,settled_at").eq("organization_id",org.id).eq("user_id",user.id).order("created_at",{ascending:false}).limit(20),
 ]):[{data:null,error:null},{data:[],error:null},{data:null,error:null},{data:[],error:null}];
 const error=[pr,rr,ir,nr].some(r=>r.error),pref=pr.data,installation=ir.data,privacy=privacySchema.safeParse(installation?.privacy_details);
 const fields=[['controller','Responsável pelo uso das câmeras'],['contact','Contato para solicitações sobre dados pessoais'],['purpose','Finalidade do monitoramento'],['areas','Áreas monitoradas'],['access','Quem pode acessar os registros'],['retention','Prazos e critérios de retenção local e na nuvem']] as const;
 const titles:Record<string,string>={activation:"Check-up e materiais de ativação",first_week:"Resumo da primeira semana",payment_5_days:"Lembrete antes do vencimento",payment_today:"Lembrete no vencimento"};
 const states:Record<string,string>={pending:"Aguardando envio",sending:"Confirmação pendente · não reenviar",accepted:"Aceito pelo WhatsApp",unknown:"Resultado incerto · requer conferência",rejected:"Recusado pelo WhatsApp",cancelled:"Cancelado"};
 return <main className="dashboard-shell"><DashboardSidebar organizationName={org.name} userEmail={user.email} active="profile"/><section className={`dashboard-content ${styles.content}`}>
 <header><span className="dashboard-eyebrow">ACOMPANHAMENTO · {org.name}</span><h1>Entregas e acompanhamento</h1><p>Materiais da instalação, primeira semana e lembretes de pagamento.</p></header><DashboardSectionTabs group="settings"/>
 {query.result&&messages[query.result]&&<p role="status">{messages[query.result]}</p>}
 {!enabled||error?<article><h2>Acompanhamento em preparação</h2><p>{error?"Não foi possível consultar seus materiais agora. Tente novamente em instantes.":"Os materiais estarão disponíveis após a liberação deste recurso."}</p></article>:<>
 <article><h2>Receber pelo WhatsApp</h2><p>Escolha o que deseja receber no seu telefone confirmado em <Link href="/dashboard/avisos">Avisos</Link>. Essas mensagens não consomem seus créditos de Avisos. Você pode desativá-las aqui.</p>
 <form action={savePreferences}><label>Como podemos chamar você?<input name="name" maxLength={80} defaultValue={pref?.contact_name??""}/></label><label><input type="checkbox" name="billing" defaultChecked={pref?.billing_enabled??false}/> Autorizo lembretes de pagamento cinco dias antes e no vencimento.</label><label><input type="checkbox" name="deliveries" defaultChecked={pref?.deliveries_enabled??false}/> Autorizo avisos dos materiais da ativação e do resumo da primeira semana.</label><Submit>Salvar preferências</Submit></form></article>
 <article><h2>Kit de apoio à LGPD</h2><p>Modelos editáveis para apoiar sua organização. Revise a finalidade, a base legal e as regras aplicáveis antes de utilizar. Os textos não certificam adequação à LGPD nem substituem avaliação jurídica.</p><form action={savePrivacy}>{fields.map(([key,label])=><label key={key}>{label}<textarea required minLength={key==="purpose"?10:3} maxLength={key==="purpose"||key==="areas"?600:key==="controller"||key==="contact"?160:300} name={key} defaultValue={(installation?.privacy_details as Record<string,string>|undefined)?.[key]??(key==="controller"?org.name:"")}/></label>)}<Submit>Salvar e preparar materiais</Submit></form>
 {privacy.success&&privacyKit(privacy.data).map((d,i)=><details key={d.title}><summary>{d.title}</summary><pre>{d.text}</pre><Download name={`monitoria-lgpd-${i+1}.txt`} text={d.text}/></details>)}</article>
 <article><h2>Instalação e check-up</h2><p>O relatório registra as verificações disponíveis na data indicada. Conexão recente não comprova análise contínua nem gravação no DVR.</p><form action={prepareReports}><Submit>Preparar relatórios disponíveis</Submit></form>
 <p>{installation?.completed_at?`Instalação confirmada em ${date(installation.completed_at)}.`:installation?.mode==="assisted"?"Aguardando acompanhamento humano.":"Checklist de instalação ainda não confirmado."}</p>
 <form action={installationAction}><input type="hidden" name="mode" value="self_service"/><label><input type="checkbox" required name="confirmed"/> Conferi as câmeras, os acontecimentos, o período disponível e as pendências do relatório.</label><Submit>Confirmar minha instalação</Submit></form><form action={installationAction}><input type="hidden" name="mode" value="assisted"/><Submit>Registrar pedido de acompanhamento</Submit></form><p><a href={appConfig.whatsappUrl}>Conversar com o atendimento</a> · Segunda a sexta, das 10h às 19h. Reuniões por vídeo são combinadas pelo atendimento, das 17h às 19h.</p></article>
 {(rr.data??[]).map(report=>{const payload=report.payload as {generatedAt?:string;cameras?:Array<{id:string;name:string;lastSeenAt?:string;healthStatus?:string;healthObservedAt?:string;issues?:string[];events?:number;sessions?:number;healthIncidents?:number}>;retentionNotice?:string};return <article data-service-report={report.id} id={report.id} key={report.id} className={query.report===report.id?styles.selected:undefined}><h2>{titles[report.kind]}</h2><p>Gerado em {date(report.created_at)}.</p>{report.period_start&&<p>Período: {date(report.period_start)} a {date(report.period_end)}.</p>}<div className={styles.scroll}><table><thead><tr><th>Câmera</th>{report.kind==="activation"?<><th>Conexão registrada</th><th>Verificação visual</th><th>Pendências registradas</th></>:<><th>Acontecimentos disponíveis</th><th>Sessões com imagens</th><th>Ocorrências de funcionamento</th></>}</tr></thead><tbody>{(payload.cameras??[]).map(c=><tr key={c.id}><td>{c.name}</td>{report.kind==="activation"?<><td>{date(c.lastSeenAt)}</td><td>{c.healthStatus==="not_assessed"?"Não avaliada":cameraHealthStatusLabel(c.healthStatus??"unknown")} · {date(c.healthObservedAt)}</td><td>{c.issues?.length?c.issues.map(cameraHealthIssueLabel).join("; "):"Nenhuma pendência registrada"}</td></>:<><td>{c.events}</td><td>{c.sessions}</td><td>{c.healthIncidents}</td></>}</tr>)}</tbody></table></div><p>{payload.retentionNotice??"Verificação automática; pendências podem exigir conferência humana. Consulte o Funcionamento para a situação atual."}</p><Link href="/dashboard/camera-health">Conferir funcionamento atual</Link> · <Link href="/dashboard/events">Consultar acontecimentos</Link><p><Print reportId={report.id}/></p></article>;})}
 {!(rr.data??[]).some(r=>r.kind==="first_week")&&<article><h2>Primeira semana</h2><p>O resumo fica disponível após sete dias do início de uma sessão com imagens recebidas. Isso não amplia o período de teste nem comprova sete dias de funcionamento contínuo.</p></article>}
 <article><h2>Histórico de mensagens</h2>{!(nr.data??[]).length?<p>Nenhuma mensagem registrada.</p>:<ul>{(nr.data??[]).map(n=><li key={n.id}>{titles[n.kind]} · {states[n.status]??"Em acompanhamento"} · {date(n.attempted_at??n.created_at)}</li>)}</ul>}</article>
 </>}
 </section></main>;
}
