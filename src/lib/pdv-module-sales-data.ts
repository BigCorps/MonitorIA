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
export async function loadLocalPdvBindings(input:{organizationId:string;cameraIds:string[]}):Promise<{cameraId:string;terminalId:string;moduleId:string;dailyFile:boolean}[]>{
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500)return [];
  try{
    const admin=createAdminClient();
    const modules=await admin.from("agent_pdv_modules").select("id,site_id,provider,kind:config->>kind").eq("organization_id",input.organizationId)
      .eq("enabled",true).not("activated_at","is",null).limit(501);
    if(modules.error||!modules.data?.length||modules.data.length>500)return [];
    const [bindings,cameras]=await Promise.all([
      admin.from("agent_pdv_terminals").select("module_id,camera_id,terminal_id").in("module_id",modules.data.map(m=>m.id)).in("camera_id",input.cameraIds).limit(1001),
      admin.from("cameras").select("id,site_id").eq("organization_id",input.organizationId).in("id",input.cameraIds).limit(501)
    ]);
    if(bindings.error||cameras.error||!bindings.data||!cameras.data||bindings.data.length>1000||cameras.data.length>500)return [];
    const sites=new Map(modules.data.map(m=>[m.id,m.site_id]));
    const dailyModules=new Set(modules.data.filter(m=>m.provider==="onii"&&m.kind==="onii_daily_file_v1").map(m=>String(m.id)));
    const cameraSites=new Map(cameras.data.map(c=>[c.id,c.site_id]));
    return bindings.data.filter(b=>sites.has(b.module_id)&&cameraSites.has(b.camera_id)&&
      sites.get(b.module_id)===cameraSites.get(b.camera_id)).map(b=>({cameraId:String(b.camera_id),terminalId:String(b.terminal_id),moduleId:String(b.module_id),dailyFile:dailyModules.has(String(b.module_id))}));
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
   if(keys.length!==3||!["syndata","onii"].includes(keys[0]!)||!(/^[0-9a-f-]{36}$/i).test(keys[1]!)||!keys[2]||keys[2].length>120)return null;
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


/** Monthly chart: narrow timestamps only, scoped to the same activated
 * module/site/terminal bindings and visibility floor as the hourly RPC.
 * No receipt JSON, clips or AI, no unbounded history. Fail closed on read
 * errors or oversized results rather than fabricate a complete series. */
export async function loadLocalPdvMonthlySales(input:{organizationId:string;cameraIds:string[];from:string;to:string;visibleFromByCamera:Record<string,number>;visibleToByCamera:Record<string,number>}):Promise<{connected:boolean;receivedAt:string[]}|null>{
 if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!input.cameraIds.length||input.cameraIds.length>500||
  !Number.isFinite(Date.parse(input.from))||!Number.isFinite(Date.parse(input.to))||Date.parse(input.to)<=Date.parse(input.from)||Date.parse(input.to)-Date.parse(input.from)>31*86400_000)return null;
 try{
  const bindings=await loadLocalPdvBindings(input);
  if(!bindings.length||bindings.length>32)return null;
  const admin=createAdminClient();
  const modules=await admin.from("agent_pdv_modules").select("id,sales_visible_from").eq("organization_id",input.organizationId)
   .eq("enabled",true).not("activated_at","is",null).in("id",[...new Set(bindings.map(b=>b.moduleId))]).limit(33);
  if(modules.error||!modules.data||modules.data.length!==new Set(bindings.map(b=>b.moduleId)).size)return null;
  const moduleById=new Map(modules.data.map(m=>[String(m.id),m]));
  const receivedAt:string[]=[];
  const unique=new Set<string>();
  for(const b of bindings){
   const m=moduleById.get(b.moduleId);
   if(!m)return null;
   const lower=Math.max(Date.parse(input.from),input.visibleFromByCamera[b.cameraId]??Infinity,m.sales_visible_from?Date.parse(m.sales_visible_from):0);
   const upper=Math.min(Date.parse(input.to),input.visibleToByCamera[b.cameraId]??-Infinity);
   if(!Number.isFinite(lower)||!Number.isFinite(upper))return null;
   if(lower>=upper)continue;
   const query=()=>admin.from("agent_pdv_receipts").select("sale_id,sale_received_at",{count:"exact"})
    .eq("module_id",b.moduleId).eq("terminal_id",b.terminalId).gte("sale_received_at",new Date(lower).toISOString()).lt("sale_received_at",new Date(upper).toISOString());
   let total:number|null=null,read=0;
   for(let offset=0;offset<20000;offset+=500){
    const res=await query().order("sale_received_at").order("sale_id").range(offset,offset+499).abortSignal(AbortSignal.timeout(5000));
    if(res.error||!res.data||typeof res.count!=="number"||res.count>20000-receivedAt.length+read)return null;
    total??=res.count;
    if(res.count!==total)return null;
    for(const row of res.data){
     const key=b.moduleId+":"+row.sale_id;
     if(unique.has(key)||!Number.isFinite(Date.parse(row.sale_received_at)))return null;
     unique.add(key);receivedAt.push(row.sale_received_at);read++;
    }
    if(read===total)break;
    if(res.data.length<500)return null;
   }
   if(read!==total)return null;
  }
  return {connected:true,receivedAt};
 }catch{return null;}
}

/** Latest accepted daily report, not the upload time or last sale hour.
 * Module IDs originate in the authenticated, site-matched binding lookup.
 * Future daily-file providers register their report-day source here. */
export async function loadLatestDailySalesDate(moduleIds:readonly string[]):Promise<string|null>{
 if(!moduleIds.length||moduleIds.length>32)return null;
 try{
  const {data,error}=await createAdminClient().from("onii_daily_facts").select("local_date")
   .in("module_id",[...moduleIds]).order("local_date",{ascending:false}).limit(1).maybeSingle();
  return !error&&typeof data?.local_date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(data.local_date)?data.local_date:null;
 }catch{return null;}
}
