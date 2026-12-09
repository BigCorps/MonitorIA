import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {projectModuleSale,type ModuleSale} from "./pdv-module-sales";

export async function loadRecentModuleSales(input:{organizationId:string;cameraIds:string[];from:string|null;to:string|null}):Promise<{sales:ModuleSale[];limited:boolean}>{
  const empty={sales:[],limited:false};
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500||!input.from||!input.to)return empty;
  try{
    const {data,error}=await createAdminClient().rpc("agent_pdv_recent_sales",{
      p_org:input.organizationId,p_cameras:input.cameraIds,p_from:input.from,p_to:input.to
    });
    if(error||!Array.isArray(data)||data.length>51)return empty;
    const sales=data.slice(0,50).flatMap(row=>{
      if(!row?.scope||!row?.row||!row?.binding)return [];
      const sale=projectModuleSale(row.scope,row.row,[row.binding]);
      return sale&&input.cameraIds.includes(sale.cameraId)?[sale]:[];
    });
    return {sales,limited:data.length>50};
  }catch{return empty;}
}

/** Counts all received local PDV sales, rather than the 50-card timeline cap.
 * The caller must supply camera IDs from the authenticated organization's scope.
 */
export async function loadLocalPdvHourlySales(input:{organizationId:string;cameraIds:string[];from:string;to:string}):Promise<{connected:boolean;counts:number[]}|null>{
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500)return null;
  try{
    const {data,error}=await createAdminClient().rpc("agent_pdv_hourly_sales",{
      p_org:input.organizationId,p_cameras:input.cameraIds,p_from:input.from,p_to:input.to
    });
    if(error||typeof data?.connected!=="boolean"||!Array.isArray(data.hours)||data.hours.length>24)return null;
    const counts=Array<number>(24).fill(0),seen=new Set<number>();
    for(const h of data.hours){
      if(!Number.isInteger(h?.slot)||h.slot<0||h.slot>=24||seen.has(h.slot)||!Number.isSafeInteger(h.sales)||h.sales<0)return null;
      counts[h.slot]=h.sales;seen.add(h.slot);
    }
    return {connected:data.connected,counts};
  }catch{return null;}
}

/** Dedicated cameras are determined by activated bindings, not by receipt
 * presence or date filters. Camera IDs must come from the authenticated org.
 * Preserve the existing PDV Legal path; no provider-specific UI routing.
 */
export async function loadLocalPdvBindings(input:{organizationId:string;cameraIds:string[]}):Promise<{cameraId:string;terminalId:string;moduleId:string}[]>{
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500)return [];
  try{
    const admin=createAdminClient();
    const modules=await admin.from("agent_pdv_modules").select("id,site_id").eq("organization_id",input.organizationId)
      .eq("enabled",true).not("activated_at","is",null).limit(501);
    if(modules.error||!modules.data?.length||modules.data.length>500)return [];
    const [bindings,cameras]=await Promise.all([
      admin.from("agent_pdv_terminals").select("module_id,camera_id,terminal_id").in("module_id",modules.data.map(m=>m.id)).in("camera_id",input.cameraIds).limit(1001),
      admin.from("cameras").select("id,site_id").eq("organization_id",input.organizationId).in("id",input.cameraIds).limit(501)
    ]);
    if(bindings.error||cameras.error||!bindings.data||!cameras.data||bindings.data.length>1000||cameras.data.length>500)return [];
    const sites=new Map(modules.data.map(m=>[m.id,m.site_id]));
    const cameraSites=new Map(cameras.data.map(c=>[c.id,c.site_id]));
    return bindings.data.filter(b=>sites.has(b.module_id)&&cameraSites.has(b.camera_id)&&
      sites.get(b.module_id)===cameraSites.get(b.camera_id)).map(b=>({cameraId:String(b.camera_id),terminalId:String(b.terminal_id),moduleId:String(b.module_id)}));
  }catch{return [];}
}

export async function loadLocalPdvCameraIds(input:{organizationId:string;cameraIds:string[]}):Promise<string[]>{
 return [...new Set((await loadLocalPdvBindings(input)).map(b=>b.cameraId))];
}

/** Source adapter for the existing numbered/cursor timeline. The old recent
 * reader remains available to detail lookup. No thumbnails or AI data here. */
export async function loadModuleSalesPage(input:{
 organizationId:string;cameraIds:string[];from:string|null;to:string|null;
 terminal:string;fiscal:"all"|"cancelled"|"reversed"|"regular";limit:number;
 cursor?:{receivedAt:string;key:string}|null;
 review?:"all"|"difference";direction?:"older"|"newer";
}):Promise<{sales:(ModuleSale&{visualEstimate?:{possibleItems:number;limited:boolean}})[];total:number;nextCursor:{receivedAt:string;key:string}|null}|null>{
 if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500||
   !input.from||!input.to||!Number.isInteger(input.limit)||input.limit<1||input.limit>5000)return null;
 try{
  let moduleId:string|null=null,saleId:string|null=null;
  if(input.cursor){
   const keys=input.cursor.key.split(":").map(decodeURIComponent);
   if(keys.length!==3||keys[0]!=="syndata"||!(/^[0-9a-f-]{36}$/i).test(keys[1]!)||!keys[2]||keys[2].length>120)return null;
   moduleId=keys[1]!;saleId=keys[2];
  }
  const versioned=input.review==="difference"||input.direction!==undefined;
  const {data,error}=await createAdminClient().rpc(versioned?"agent_pdv_sales_page_v2":"agent_pdv_sales_page",{
   p_org:input.organizationId,p_cameras:input.cameraIds,p_from:input.from,p_to:input.to,
   p_terminal:input.terminal,p_fiscal:input.fiscal,p_limit:input.limit,
   p_cursor_at:input.cursor?.receivedAt??null,p_cursor_module:moduleId,p_cursor_sale:saleId,
   ...(versioned?{p_review:input.review??"all",p_direction:input.direction??"older"}:{}),
  });
  if(error||!data||!Number.isSafeInteger(data.total)||data.total<0||!Array.isArray(data.rows)||data.rows.length>input.limit+1)return null;
  const sales:(ModuleSale&{visualEstimate?:{possibleItems:number;limited:boolean}})[]=[];
  for(const row of data.rows.slice(0,input.limit)){
   if(!row?.scope||!row?.row||!row?.binding)return null;
   const sale=projectModuleSale(row.scope,row.row,[row.binding]);
   if(!sale||!input.cameraIds.includes(sale.cameraId))return null;
   if(input.review==="difference"){
    const e=row.estimate;
    if(!e||!Number.isSafeInteger(e.possibleItems)||e.possibleItems<1||e.possibleItems>100||typeof e.limited!=="boolean")return null;
    sales.push({...sale,visualEstimate:{possibleItems:e.possibleItems,limited:e.limited}});
   }else sales.push(sale);
  }
  if(new Set(sales.map(s=>s.key)).size!==sales.length)return null;
  const tail=sales.at(-1);
  return {sales,total:data.total,nextCursor:data.rows.length>input.limit&&tail?{receivedAt:tail.receivedAt,key:tail.key}:null};
 }catch{return null;}
}
