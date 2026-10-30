import { z } from "zod";
import { createClient } from "@/src/lib/supabase/server";
import { openServiceTarget } from "@/app/dashboard/entregas/target-action";
import { Submit } from "@/app/dashboard/entregas/buttons";
/** A link never silently selects a different invoice or organization. RLS applies to the lookup. */
export async function ServiceTarget({id,kind,currentOrg,userId}:{id:string|undefined;kind:"invoice"|"report";currentOrg:string|null;userId:string}){
 if(!id||!z.string().uuid().safeParse(id).success)return null;
 const db=await createClient();
 const row=await db.from(kind==="invoice"?"billing_invoices":"customer_service_reports").select("organization_id").eq("id",id).maybeSingle();
 if(row.error||!row.data||row.data.organization_id===currentOrg)return null;
 const member=await db.from("organization_members").select("role").eq("organization_id",row.data.organization_id).eq("user_id",userId).maybeSingle();
 if(member.error||!member.data||!["owner","admin"].includes(member.data.role))return null;
 return <main className="dashboard-content"><h1>Abrir na organização correta</h1><p>Este link pertence a outra organização da sua conta. Confirme a troca da empresa selecionada para consultar os dados.</p><form action={openServiceTarget}><input type="hidden" name="id" value={id}/><input type="hidden" name="kind" value={kind}/><Submit>Selecionar empresa e abrir</Submit></form></main>;
}
