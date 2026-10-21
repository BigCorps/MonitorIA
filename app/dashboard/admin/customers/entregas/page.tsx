import Link from "next/link";
import { requireCustomerServiceOperator } from "@/src/customer-service/operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { completeAssistedInstallation } from "./actions";
import { Submit } from "@/app/dashboard/entregas/buttons";
export const dynamic="force-dynamic";
export default async function Page(){
 await requireCustomerServiceOperator();
 if(process.env.MONITORIA_CUSTOMER_SERVICE_ENABLED!=="true")return <main><h1>Entregas e lembretes</h1><p>Recurso em preparação.</p></main>;
 const db=createAdminClient();
 const [notifications,installations,reports]=await Promise.all([
 db.from("customer_service_notifications").select("id,organization_id,kind,status,created_at,attempted_at,outcome_code,due_at,organization:organizations(name)").order("created_at",{ascending:false}).limit(100),
 db.from("customer_service_installations").select("organization_id,mode,completed_at,organization:organizations(name)").eq("mode","assisted").is("completed_at",null).limit(100),
 db.from("customer_service_reports").select("id,organization_id,kind,created_at,organization:organizations(name)").order("created_at",{ascending:false}).limit(100),
 ]);
 if([notifications,installations,reports].some(r=>r.error))return <main><h1>Entregas e lembretes</h1><p>Não foi possível consultar o acompanhamento agora.</p></main>;
 const name=(r:any)=>Array.isArray(r.organization)?r.organization[0]?.name:r.organization?.name;
 const titles:Record<string,string>={activation:"Materiais de ativação",first_week:"Primeira semana",payment_5_days:"Pagamento em 5 dias",payment_today:"Pagamento hoje"};
 const reasons:Record<string,string>={template_pending:"Aguardando aprovação do template na Meta",blocked:"Conferir autorização do telefone",window_changed:"Janela de atendimento mudou",outside_hours:"Aguardando horário de envio",gateway_unavailable:"Serviço de envio indisponível"};
 const states:Record<string,string>={pending:"Aguardando",sending:"Aguardando confirmação — não reenviar",accepted:"Aceito pela Meta",rejected:"Recusado pela Meta",cancelled:"Cancelado",unknown:"Resultado incerto — conferir na Meta"};
 return <main className="dashboard-content"><Link href="/dashboard/admin/customers">Voltar para clientes</Link><h1>Entregas e lembretes</h1><p>Últimos 100 registros de cada lista. Aceite pela Meta não comprova entrega ou leitura. Resultados incertos exigem conferência e não são reenviados automaticamente.</p><h2>Instalações acompanhadas pendentes</h2>{(installations.data??[]).map(r=><article key={r.organization_id}><h3>{name(r)}</h3><form action={completeAssistedInstallation}><input type="hidden" name="organization_id" value={r.organization_id}/><label><input type="checkbox" name="confirmed" required/> Conferi a instalação com o cliente e as pendências do check-up.</label><Submit>Registrar conclusão acompanhada</Submit></form></article>)}<h2>Entregas preparadas</h2><ul>{(reports.data??[]).map(r=><li key={r.id}>{name(r)} · {titles[r.kind]} · {r.created_at}</li>)}</ul><h2>Mensagens e pendências</h2><ul>{(notifications.data??[]).map(r=><li key={r.id}>{name(r)} · {titles[r.kind]} · {states[r.status]}{r.outcome_code&&reasons[r.outcome_code]?" · "+reasons[r.outcome_code]:""} · {r.created_at}</li>)}</ul><p>Aprovação de templates é verificada na Meta antes de cada envio fora da janela. Consulte o detalhe da cobrança no financeiro global.</p><Link href="/dashboard/admin/finance">Abrir financeiro</Link></main>;
}
