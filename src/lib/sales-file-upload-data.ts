import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {createCsvRpcRepository} from "@/src/pdv/csv-daily-rpc-repository";
import {canUploadFiles,fileUploadEnabled,type FileUploadActor,type FileUploadModule} from "@/src/pdv/file-upload-boundary";

export function dailyFileUploadEnabled(){return fileUploadEnabled(process.env.MONITORIA_SALES_FILE_IMPORT_ENABLED);}
export function dailyFileUploadRepository(admin=createAdminClient()){
 return createCsvRpcRepository((name,args)=>admin.rpc(name,args));
}
type ModuleList={state:"disabled"|"ready"|"unavailable";modules:FileUploadModule[];configured:boolean};
export async function loadDailyFileUploadModules(actor:FileUploadActor):Promise<ModuleList>{
 if(!dailyFileUploadEnabled())return {state:"disabled",modules:[],configured:false};
 const unavailable:ModuleList={state:"unavailable",modules:[],configured:false};
 try{
  const admin=createAdminClient();
  const query=await admin.from("sales_file_modules").select("id,daily_upload_ready,enabled,paused")
   .eq("organization_id",actor.organizationId).eq("approved",true).order("id").limit(21);
  if(query.error||!query.data||query.data.length>20)return unavailable;
  const configured=query.data.length>0;
  // The server-rendered page already resolved current membership. Non-admins
  // receive only the connected/configured boolean, never module identifiers.
  if(!canUploadFiles(actor))return {state:"ready",modules:[],configured};
  const repo=dailyFileUploadRepository(admin);
  const modules:FileUploadModule[]=[];
  for(const row of query.data){
   if(!row.daily_upload_ready||!row.enabled||row.paused)continue;
   const ctx=await repo.loadAuthorizedContext({actorId:actor.actorId,organizationId:actor.organizationId,moduleId:String(row.id)});
   if(!ctx||ctx.dailyUploadReady!==true)continue;
   const format=ctx.profile.fileFormat??"csv";
   if(format!=="csv"&&format!=="xlsx")return unavailable;
   const siteIds=[...new Set(ctx.grants.map(g=>g.siteId))];
   if(!siteIds.length||siteIds.length>100)return unavailable;
   const sites=await admin.from("sites").select("id,name").eq("organization_id",actor.organizationId).in("id",siteIds);
   if(sites.error||!sites.data||sites.data.length!==siteIds.length)return unavailable;
   const terminals=ctx.grants.map(g=>g.branchCode+" / "+g.terminalId).sort().join(", ");
   modules.push({id:String(row.id),format,label:sites.data.map(s=>String(s.name)).sort().join(", ")+" · "+terminals});
  }
  return {state:"ready",modules,configured};
 }catch{return unavailable;}
}
