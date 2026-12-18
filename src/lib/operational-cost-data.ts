import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { nonnegativeNumber } from "./operational-cost-values";

const PAGE_SIZE=50;
const ORGANIZATION_LIMIT=500;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export type OperationalCameraCost={
  id:string;name:string;storageBytes:number|null;estimatedAiUsd:number|null;
  productionAiUsd:number|null;experimentalAiUsd:number|null;events:number|null;modelCalls:number|null;updatedAt:string|null;
};

export function normalizeOperationalCostQuery(query:{organization?:unknown;month?:unknown;page?:unknown}, now=new Date()) {
  const organization=typeof query.organization==="string"&&UUID.test(query.organization)?query.organization.toLowerCase():"";
  const current=now.toISOString().slice(0,7);
  const month=typeof query.month==="string"&&/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(query.month)&&query.month<=current?query.month:current;
  const raw=typeof query.page==="string"&&/^\d{1,5}$/.test(query.page)?Number(query.page):1;
  return {organization,month,page:Math.min(10000,Math.max(1,raw))};
}

function nullableDate(value:unknown){return typeof value==="string"&&Number.isFinite(Date.parse(value))?value:null;}
function usage(row:Record<string,unknown>|undefined){
  return {
    estimatedAiUsd:nonnegativeNumber(row?.estimated_ai_cost_usd),
    productionAiUsd:nonnegativeNumber(row?.production_ai_cost_usd),
    experimentalAiUsd:nonnegativeNumber(row?.experimental_ai_cost_usd),
    events:nonnegativeNumber(row?.events_count),
    modelCalls:nonnegativeNumber(row?.total_model_calls),
    updatedAt:nullableDate(row?.updated_at),
  };
}

/** Internal operator must be verified by the page before calling. No public route, write, cache or cron. */
export async function loadOperationalCostData(input:ReturnType<typeof normalizeOperationalCostQuery>){
  const admin=createAdminClient();
  const available=await admin.from("organizations").select("id,name").order("name").order("id").limit(ORGANIZATION_LIMIT+1);
  if(available.error)throw Error("operational_cost_organizations_unavailable");
  const choices=(available.data??[]).slice(0,ORGANIZATION_LIMIT);
  const selected=input.organization?choices.find(row=>row.id===input.organization)??null:null;
  const orgsTruncated=(available.data??[]).length>ORGANIZATION_LIMIT;
  if(input.organization&&!selected&&orgsTruncated){
    const extra=await admin.from("organizations").select("id,name").eq("id",input.organization).maybeSingle();
    if(extra.error)throw Error("operational_cost_organization_unavailable");
    if(extra.data)choices.push(extra.data);
  }
  const org=input.organization?choices.find(row=>row.id===input.organization)??null:null;
  if(!org)return {choices,orgsTruncated,detail:null};
  const offset=(input.page-1)*PAGE_SIZE;
  const [orgUsage,inventory]=await Promise.all([
    admin.from("organization_usage_monthly").select("estimated_ai_cost_usd,production_ai_cost_usd,experimental_ai_cost_usd,events_count,total_model_calls,updated_at,active_cameras")
      .eq("organization_id",org.id).eq("usage_month",input.month+"-01").maybeSingle(),
    // Reuse the existing retention inventory. This is a present metadata
    // snapshot, not byte-hours, actual storage invoice or historical storage.
    admin.from("camera_retention_usage").select("camera_id,camera_name,total_bytes")
      .eq("organization_id",org.id).order("camera_id").range(offset,offset+PAGE_SIZE),
  ]);
  if(orgUsage.error||inventory.error)throw Error("operational_cost_data_unavailable");
  const allRows=inventory.data??[];
  const pageRows=allRows.slice(0,PAGE_SIZE);
  const ids=pageRows.map(row=>String(row.camera_id));
  const cameraUsage=ids.length?await admin.from("camera_usage_monthly").select("camera_id,estimated_ai_cost_usd,production_ai_cost_usd,experimental_ai_cost_usd,events_count,total_model_calls,updated_at")
    .eq("organization_id",org.id).eq("usage_month",input.month+"-01").in("camera_id",ids):{data:[],error:null};
  if(cameraUsage.error)throw Error("operational_cost_camera_usage_unavailable");
  const byId=new Map((cameraUsage.data??[]).map(row=>[String(row.camera_id),row]));
  const cameras:OperationalCameraCost[]=pageRows.map(row=>({
    id:String(row.camera_id),name:String(row.camera_name),storageBytes:nonnegativeNumber(row.total_bytes),
    ...usage(byId.get(String(row.camera_id))),
  }));
  const summary={...usage(orgUsage.data??undefined),activeCameras:nonnegativeNumber(orgUsage.data?.active_cameras)};
  return {choices,orgsTruncated,detail:{organizationName:String(org.name),summary,cameras,hasNext:allRows.length>PAGE_SIZE,inventoryAt:new Date().toISOString()}};
}
