// Only the explicitly authorized Dreams Foods organization; no clock-of-day routing.
export const DREAMS_FOODS_ORG="551ce365-83ed-40b4-9b28-574e0adb228f";
export const LUNA_WAIT_MS=30*60*1000;
export function overdueLunaEnabled(org:string){
 return org===DREAMS_FOODS_ORG&&process.env.PDV_V4_LUNA_OVERDUE_ENABLED==="true"&&process.env.PDV_LEGAL_CRON_ENABLED==="true"&&!!process.env.OPENAI_API_KEY?.trim();
}
export function overdueCutoff(now=Date.now()){return new Date(now-LUNA_WAIT_MS).toISOString();}
export function isOverdue(readyAt:unknown,now=Date.now()){
 return typeof readyAt==="string"&&Number.isFinite(Date.parse(readyAt))&&Date.parse(readyAt)<=now-LUNA_WAIT_MS;
}
export function allPartsOverdue(parts:readonly {ready_at?:string|null}[],now=Date.now()){
 return parts.length>=2&&parts.every(p=>isOverdue(p.ready_at,now));
}
