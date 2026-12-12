export type ActivityPeriod="day"|"month";
export function activityPeriod(value:string,integrated:boolean):ActivityPeriod {
 return integrated&&value==="month"?"month":"day";
}
export function orderedActivitySites<T extends {id:string}>(sites:readonly T[],cameras:readonly {siteId:string;pairingStatus:string;sourceKind:string}[]):T[]{
 const paired=new Set(cameras.filter(c=>c.sourceKind==="live_camera"&&c.pairingStatus==="paired").map(c=>c.siteId));
 // Preserve creation order inside each group. Connected locations stay together.
 return [...sites.filter(s=>paired.has(s.id)),...sites.filter(s=>!paired.has(s.id))];
}
export function activityBucketIndex(starts:readonly number[],end:number,at:number):number{
 if(!Number.isFinite(at)||!starts.length||at<starts[0]!||at>=end)return -1;
 for(let i=starts.length-1;i>=0;i--)if(at>=starts[i]!)return i;
 return -1;
}
