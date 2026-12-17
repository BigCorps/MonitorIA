/** HTTP admission boundary; no database or environment access in this module. */
import {MAX_CSV_BYTES} from "./csv-sales-diagnostic";
import {readDiagnosticMultipart} from "./diagnostic-multipart";
import {importAuthorizedDailyCsv,type CsvImportRepository} from "./csv-daily-ingestion";

export type FileUploadActor={actorId:string;organizationId:string;role:string};
export type FileUploadFormat="csv"|"xlsx";
export type FileUploadModule={id:string;label:string;format:FileUploadFormat};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY=MAX_CSV_BYTES+16_000;
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const error=(message:string,status:number)=>reply({message},status);
export function fileUploadEnabled(value:string|undefined){return value==="true";}
export function canUploadFiles(actor:FileUploadActor|null):actor is FileUploadActor{
 return !!actor&&UUID.test(actor.actorId)&&UUID.test(actor.organizationId)&&["owner","admin"].includes(actor.role);
}
export function gatedFileUploadRepository(repo:CsvImportRepository,format:FileUploadFormat):CsvImportRepository{
 return {
  async loadAuthorizedContext(scope){
   const ctx=await repo.loadAuthorizedContext(scope);
   if(!ctx||ctx.dailyUploadReady!==true)return null;
   if((ctx.profile.fileFormat??"csv")!==format)throw new Error("file_format_changed");
   return ctx;
  },
  commitIfCurrent:batch=>repo.commitIfCurrent(batch),
  ...(repo.commitOniiSnapshotIfCurrent?{commitOniiSnapshotIfCurrent:batch=>repo.commitOniiSnapshotIfCurrent!(batch)}:{}),
 };
}
async function boundedForm(request:Request,declared:number){
 const reader=request.body?.getReader();
 if(!reader)throw new Error("invalid_body");
 const buffer=new Uint8Array(declared);
 let used=0;
 try{
  for(;;){
   const {value,done}=await reader.read();
   if(done)break;
   if(used+value.byteLength>declared||used+value.byteLength>MAX_BODY){
    await reader.cancel();throw new Error("invalid_body");
   }
   buffer.set(value,used);used+=value.byteLength;
  }
 }finally{reader.releaseLock();}
 if(used!==declared)throw new Error("invalid_body");
 return new Request(request.url,{method:"POST",headers:{"content-type":request.headers.get("content-type")!},body:buffer}).formData();
}
export async function handleDailyFileUpload(request:Request,deps:{
 enabled:boolean;authenticate:()=>Promise<FileUploadActor|null>;repository:()=>CsvImportRepository;
}):Promise<Response>{
 if(!deps.enabled)return error("O carregamento diário ainda não está disponível.",404);
 if(request.headers.get("origin")!==new URL(request.url).origin)return error("Origem inválida.",403);
 let actor:FileUploadActor|null;
 try{actor=await deps.authenticate();}catch{return error("Não foi possível verificar seu acesso.",503);}
 if(!actor)return error("Entre na sua conta novamente.",401);
 if(!canUploadFiles(actor))return error("Somente administradores da empresa podem carregar relatórios.",403);
 if(!/^multipart\/form-data\s*;/i.test(request.headers.get("content-type")??""))return error("Envie um arquivo de vendas válido.",415);
 const length=request.headers.get("content-length"),size=Number(length);
 if(length!==null&&(!/^\d+$/.test(length)||!Number.isSafeInteger(size)||size<=0||size>MAX_BODY))return error("Envie um arquivo de até 750 KB.",413);
 let form:FormData;
 if(length===null){
  const parsed=await readDiagnosticMultipart(request);
  if(!parsed.ok)return error(parsed.message,parsed.status);
  form=parsed.form;
 }else{
  try{form=await boundedForm(request,size);}catch{return error("Não foi possível ler o envio. Selecione o arquivo novamente.",400);}
 }
 const moduleId=form.get("moduleId"),file=form.get("file");
 if([...form.keys()].length!==2||typeof moduleId!=="string"||!UUID.test(moduleId)||!(file instanceof File)||
    !file.size||file.size>MAX_CSV_BYTES||!/\.(csv|xlsx)$/i.test(file.name))
  return error("Selecione uma integração e um único CSV ou Excel (.xlsx) de até 750 KB.",400);
 const format:FileUploadFormat=/\.xlsx$/i.test(file.name)?"xlsx":"csv";
 try{
  const result=await importAuthorizedDailyCsv(new Uint8Array(await file.arrayBuffer()),
   {actorId:actor.actorId,organizationId:actor.organizationId,moduleId},
   gatedFileUploadRepository(deps.repository(),format));
  // Only aggregate committed counts. Do not disclose receipt content, raw
  // parser errors/values, internal grants or file names.
  return reply({state:result.state,rows:result.rows,rejected:result.rejected,
   inserted:result.inserted,duplicates:result.duplicates,conflicts:result.conflicts,blocked:result.blocked,...("missing" in result&&typeof result.missing==="number"?{missing:result.missing}:{})});
 }catch(e){
  const code=e instanceof Error?e.message:"";
  if(code==="csv_import_not_authorized")return error("Esta integração não está autorizada para carregamento diário.",403);
  if(code==="file_format_changed")return error("Use o formato de arquivo aprovado para esta integração.",422);
  if(code.startsWith("onii_")&&code!=="onii_snapshot_repository_unavailable")return error("O relatório Onii requer revisão do formato, valores ou situação das transações.",422);
  if(code==="header_changed"||code==="encoding_changed"||code==="unbound_terminal"||code==="invalid_rows"||code==="invalid_file"||code==="invalid_file_size"||code==="invalid_value"||code.startsWith("Excel inválido ou não suportado.")||code==="Aspas inválidas no CSV."||code==="O arquivo contém aspas sem fechamento."||code==="O arquivo excede 100 colunas."||code==="O arquivo excede 10 mil linhas de dados.")
   return error("O relatório não corresponde ao formato ou aos caixas cadastrados. Confira a exportação.",422);
  return error("Não foi possível concluir o carregamento. Confira o formato ou tente novamente; se já enviado, o relatório não será duplicado.",503);
 }
}
