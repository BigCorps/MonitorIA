import {NextResponse} from "next/server";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {readDiagnosticMultipart} from "@/src/pdv/diagnostic-multipart";
import {parseOniiDailyFile,oniiImportPayload} from "@/src/pdv/onii-fiscal-import";
import {oniiDailyVariations} from "@/src/pdv/onii-daily-snapshot";
import {consumeRateLimit} from "@/src/lib/rate-limit";
export const runtime="nodejs";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
 try{
  if(request.headers.get("origin")!==new URL(request.url).origin)return reply({message:"Origem inválida."},403);
  const user=await getAuthenticatedUser();
  if(!user)return reply({message:"Entre na sua conta novamente."},401);
  const org=await getCurrentOrganization(user.id);
  if(!org||!["owner","admin"].includes(org.role))return reply({message:"Somente administradores podem importar vendas."},403);
  const rate=await consumeRateLimit({scope:"onii-daily-file",subject:user.id,limit:12,windowSeconds:60});
  if(!rate.allowed)return reply({message:"Aguarde antes de enviar outro arquivo."},429);
  const parsed=await readDiagnosticMultipart(request);
  if(!parsed.ok)return reply({message:parsed.message},parsed.status);
  const form=parsed.form,file=form.get("file"),id=form.get("module");
  if(form.getAll("file").length!==1||form.getAll("module").length!==1||[...form.keys()].some(k=>!["file","module"].includes(k))||!(file instanceof File)||typeof id!=="string"||!/^[a-f0-9-]{36}$/i.test(id))return reply({message:"Selecione o relatório e a unidade."},400);
  const admin=createAdminClient();
  const {data:m,error}=await admin.from("agent_pdv_modules").select("id,branch_code,config").eq("id",id).eq("organization_id",org.id).eq("provider","onii").eq("enabled",true).eq("paused",false).maybeSingle();
  if(error||!m||m.config?.kind!=="onii_daily_file_v1"||typeof m.config.exportStore!=="string"||!Array.isArray(m.config.headers))return reply({message:"Integração não disponível."},404);
  const binding=await admin.from("agent_pdv_terminals").select("terminal_id").eq("module_id",id).limit(2);
  if(binding.error||binding.data?.length!==1)return reply({message:"Vínculo do caixa indisponível."},409);
  let snapshot,rows;
  try{
   snapshot=parseOniiDailyFile(new Uint8Array(await file.arrayBuffer()),file.name,{organizationId:org.id,moduleId:id,branchCode:m.branch_code,terminalId:binding.data[0].terminal_id,exportStore:m.config.exportStore,headers:m.config.headers});
   rows=oniiImportPayload(snapshot);
  }catch(e){
   const code=e instanceof Error&&/^onii_[a-z_]{1,60}$/.test(e.message)?e.message:"onii_file_validation";
   console.warn("onii_daily_import_rejected",{code});
   return reply({message:"O relatório não corresponde ao formato Onii homologado ou contém valores que precisam ser conferidos. Nenhuma venda foi importada."},422);}
  const result=await admin.rpc("import_onii_daily_sales",{p_org:org.id,p_module:id,p_user:user.id,p_date:snapshot.localDate,p_rows:rows});
  if(result.error)return reply({message:"Não foi possível importar. Verifique se é o relatório completo de um dia encerrado, sem alterações em registros já importados, e se a câmera está autorizada."},409);
  const review=oniiDailyVariations(snapshot);
  if(review.layoutChanged||review.unrecognizedStatuses||review.unrecognizedPaymentMethods)
   console.warn("onii_daily_import_variations",{date:snapshot.localDate,...review});
  return reply({date:snapshot.localDate,...result.data,review,automaticEvidence:m.config?.oniiDailyArchive?.version===1});
 }catch{return reply({message:"Não foi possível importar neste momento."},503);}
}
