import {NextResponse} from "next/server";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {notifyIntegrationRequest} from "@/src/lib/integration-request-notification";
import {diagnoseSalesCsv,MAX_CSV_BYTES} from "@/src/pdv/csv-sales-diagnostic";

import {diagnoseSalesXlsx} from "@/src/pdv/xlsx-sales-diagnostic";
import {readDiagnosticMultipart} from "@/src/pdv/diagnostic-multipart";

export const runtime="nodejs";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
 try{
  const origin=request.headers.get("origin");
  if(!origin||origin!==new URL(request.url).origin)return reply({message:"Origem inválida."},403);
  const user=await getAuthenticatedUser();
  if(!user)return reply({message:"Entre na sua conta novamente."},401);
  const org=await getCurrentOrganization(user.id);
  if(!org||!["owner","admin"].includes(org.role))return reply({message:"Somente administradores da empresa podem enviar o diagnóstico."},403);
  const parsed=await readDiagnosticMultipart(request);
  if(!parsed.ok)return reply({message:parsed.message},parsed.status);
  const form=parsed.form;
  if(form.getAll("provider").length!==1||form.getAll("file").length!==1||form.getAll("action").length>1||[...form.keys()].some(key=>!["provider","file","action"].includes(key)))return reply({message:"Envie apenas um relatório e o nome do sistema."},400);
  const provider=form.get("provider"),file=form.get("file"),action=form.get("action");
  if(action!==null&&action!=="preview"&&action!=="submit")return reply({message:"Operação inválida."},400);
  if(typeof provider!=="string"||!provider.trim()||provider.trim().length>120||!(file instanceof File)||!file.size||file.size>MAX_CSV_BYTES||!/\.(csv|xlsx)$/i.test(file.name))return reply({message:"Informe o sistema e um CSV ou Excel (.xlsx) válido de até 750 KB."},400);
  let report:ReturnType<typeof diagnoseSalesCsv>;
  try{const bytes=new Uint8Array(await file.arrayBuffer());report=/\.xlsx$/i.test(file.name)?diagnoseSalesXlsx(bytes):diagnoseSalesCsv(bytes);}
  catch(e){return reply({message:e instanceof Error?e.message:"Arquivo inválido."},400);}
  if(action==="preview")return reply({report});
  // Persist only the structural diagnostic; no rows, filenames, card/customer data or raw CSV.
  const details=JSON.stringify({version:1,kind:"csv_sales_diagnostic",encoding:report.encoding,delimiter:report.delimiter,headerRow:report.headerRow,rows:report.rows,columns:report.columns,fields:report.fields.map(f=>({key:f.key,state:f.state,nonEmpty:f.nonEmpty,columns:f.columns})),blocking:report.blocking,warnings:report.warnings});
  const admin=createAdminClient();
  // Repeated submissions of the same pending structural diagnostic reuse its reference.
  const prior=await admin.from("integration_requests").select("id")
    .eq("organization_id",org.id).eq("version_notes","csv_sales_diagnostic/v1")
    .eq("other_system",provider.trim()).eq("details",details)
    .in("status",["new","reviewing","waiting_vendor"]).limit(1).maybeSingle();
  if(prior.error)return reply({message:"Não foi possível verificar o diagnóstico anterior."},503);
  if(prior.data)return reply({requestId:String(prior.data.id)});
  const {data,error}=await admin.from("integration_requests").insert({organization_id:org.id,requested_by_user_id:user.id,requester_email:user.email,systems:["other_system"],other_system:provider.trim(),integration_access:"no_access",business_type:"other",use_cases:["quantity_mismatch","evidence_clip"],status:"new",version_notes:"csv_sales_diagnostic/v1",details}).select("id").single();
  if(error||!data)return reply({message:"Não foi possível registrar o diagnóstico. Tente novamente."},503);
  const notification=await notifyIntegrationRequest({
    requestId:String(data.id),organizationName:org.name,organizationId:org.id,
    requesterEmail:user.email??null,contactPhone:null,systems:["Arquivo de vendas"],
    useCases:["Conferência fiscal e evidências"],businessType:"Não informado",
    locationsCount:1,camerasCount:1,versionNotes:"Diagnóstico estrutural de arquivo de vendas",
    integrationAccess:"Exportação de arquivo",supplierContact:null,otherSystem:provider.trim(),
    details:"Campos essenciais pendentes: "+(report.blocking.join(", ")||"Nenhum estrutural. Semântica e vínculos ainda precisam ser validados.")
  });
  await admin.from("integration_requests").update(notification.ok
    ? {email_sent_at:new Date().toISOString(),notification_error:null}
    : {notification_error:notification.error}).eq("id",data.id).eq("organization_id",org.id);
  return reply({requestId:String(data.id)});
 }catch{return reply({message:"Não foi possível registrar o diagnóstico. Tente novamente."},400);}
}

