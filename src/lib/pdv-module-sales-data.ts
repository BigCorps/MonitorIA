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
