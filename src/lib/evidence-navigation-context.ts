// The detail pages retain the exact effective period of the listing. All
// camera IDs are rechecked against the authorized organization on the server.
export const evidenceContextKeys=["from","to","site","camera","cameras","stream","range","chart_hour","age","snapshot","type","review","page","event_offset","pdv_cursor","pdv_done","pdv_fiscal","pdv_review","pdv_terminal","activity_period","nav_from","nav_to"] as const;
export function evidenceContext(raw:Record<string,string|string[]|undefined>){
 const params=new URLSearchParams();
 for(const key of evidenceContextKeys){
  const v=raw[key];const value=Array.isArray(v)?v[0]:v;
  if(value)params.set(key,value.slice(0,key==="cameras"?18000:500));
 }
 return params;
}
export function evidenceWindow(params:URLSearchParams){
 const from=params.get("nav_from"),to=params.get("nav_to");
 if(!from||!to)return null;
 const a=Date.parse(from),b=Date.parse(to);
 if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||b>Date.now()+60000)return null;
 return {from:new Date(a).toISOString(),to:new Date(b).toISOString()};
}
export function evidenceListHref(params:URLSearchParams){
 const p=new URLSearchParams(params);p.delete("nav_from");p.delete("nav_to");
 return "/dashboard/events"+(p.size?"?"+p.toString():"");
}
