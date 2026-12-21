import type {SupabaseClient} from "@supabase/supabase-js";

export type HistoricalEvidenceWindow={period_start:string;capture_end:string;view_until:string;plan_code:string;trial_id:string|null};

/** Service-only lookup; callers must have already authenticated the org.
 * Never consume this in an ingestion, analysis or capture authorization. */
export async function loadHistoricalEvidenceWindow(db:SupabaseClient,org:string,camera:string,now=Date.now()):Promise<HistoricalEvidenceWindow|null>{
 const {data,error}=await db.rpc("monitoria_historical_evidence_window_v1",{p_org:org,p_camera:camera});
 if(error||!Array.isArray(data)||data.length!==1)return null;
 const w=data[0] as HistoricalEvidenceWindow;
 const start=Date.parse(w.period_start),end=Date.parse(w.capture_end),until=Date.parse(w.view_until);
 return Number.isFinite(start)&&Number.isFinite(end)&&Number.isFinite(until)&&start<end&&end<=now&&until>now&&until===end+7*86400_000?w:null;
}
export function historicalClipDeadline(w:HistoricalEvidenceWindow|null,clip:{requested_start_at:string;requested_end_at:string;ready_at:string|null;expires_at:string},saleAt:string,now=Date.now()):number|null{
 if(!w||w.plan_code!=="intensive")return null;
 const start=Date.parse(w.period_start),end=Date.parse(w.capture_end),until=Date.parse(w.view_until);
 const a=Date.parse(clip.requested_start_at),b=Date.parse(clip.requested_end_at),ready=Date.parse(clip.ready_at??""),sale=Date.parse(saleAt),expires=Date.parse(clip.expires_at);
 return [start,end,until,a,b,ready,sale,expires].every(Number.isFinite)&&
  start<=a&&a<b&&b<=end&&ready>=a&&ready<=end&&sale>=start&&sale<=end&&end<=now&&until>now&&expires>now
   ?Math.min(expires,until):null;
}
export function evidenceSignatureLifetime(deadline:number,maxSeconds:number,now=Date.now()):number|null{
 const seconds=Math.floor((deadline-now)/1000);
 return Number.isFinite(seconds)&&seconds>0?Math.min(maxSeconds,seconds):null;
}
