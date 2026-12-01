import {isAuthorizedPdvTerminal} from "./authorized-terminals";

export type SharedPdvBinding={zone_id:string;branch_code:string;terminal_id:string;status:string};
export type SharedPdvServiceZone={id:string;name:string;zone_type:string};
export type SharedPdvPair=readonly [{id:string;name:string;terminalId:string},{id:string;name:string;terminalId:string}];
export function sharedPdvPair(bindings:readonly SharedPdvBinding[],zones:readonly SharedPdvServiceZone[],organizationId:string,authorized:string|undefined):SharedPdvPair|null{
 const active=bindings.filter(b=>b.status==="draft");
 if(active.length!==2)return null;
 const [a,b]=active;
 if(!a||!b||a.branch_code!==b.branch_code||a.terminal_id===b.terminal_id||a.zone_id===b.zone_id)return null;
 const one=zones.find(z=>z.id===a.zone_id&&z.zone_type==="service"),two=zones.find(z=>z.id===b.zone_id&&z.zone_type==="service");
 if(!one||!two||!active.every(v=>isAuthorizedPdvTerminal(authorized,organizationId,v.branch_code,v.terminal_id)))return null;
 return [{id:one.id,name:one.name,terminalId:a.terminal_id},{id:two.id,name:two.name,terminalId:b.terminal_id}];
}
export function sharedPdvEnabled(raw:unknown,pair:SharedPdvPair):boolean{
 if(!raw||typeof raw!=="object")return false;
 const v=raw as Record<string,unknown>;
 return v.enabled===true&&typeof v.effectiveFrom==="string"&&Number.isFinite(Date.parse(v.effectiveFrom))&&Array.isArray(v.zoneIds)&&v.zoneIds.length===2&&pair.every(z=>(v.zoneIds as unknown[]).includes(z.id));
}
export function sharedPdvMetadata(raw:unknown,pair:SharedPdvPair,enabled:boolean,now:string):Record<string,unknown>{
 const metadata=raw&&typeof raw==="object"&&!Array.isArray(raw)?{...raw as Record<string,unknown>}:{};
 if(!enabled){delete metadata.sharedPdvReview;return metadata;}
 if(!sharedPdvEnabled(metadata.sharedPdvReview,pair))metadata.sharedPdvReview={enabled:true,effectiveFrom:now,zoneIds:pair.map(z=>z.id)};
 return metadata;
}
