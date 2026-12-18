/** The Onii report uses the Sao Paulo civil day (UTC-3). Only closed days
 * within the local archive's 72-hour recovery horizon may be requested. */
const dayMs=86400000;
export const ONII_ARCHIVE_DAYS=3;
export function oniiLocalDay(ms:number):string{
 return new Date(ms-3*3600000).toISOString().slice(0,10);
}
export function validOniiDay(day:string):boolean{
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const ms=Date.parse(day+"T03:00:00Z");
 return Number.isFinite(ms)&&oniiLocalDay(ms)===day;
}
export function oniiClosedArchiveDays(firstDay:string,now=Date.now()):string[]{
 if(!validOniiDay(firstDay)||!Number.isFinite(now))return [];
 return Array.from({length:ONII_ARCHIVE_DAYS},(_,i)=>oniiLocalDay(now-(i+1)*dayMs))
  .filter(d=>d>=firstDay).reverse();
}
export function oniiDayWindow(day:string){
 if(!validOniiDay(day))throw new Error("invalid_day");
 const start=Date.parse(day+"T03:00:00Z");
 return {start:new Date(start).toISOString(),end:new Date(start+dayMs).toISOString()};
}
