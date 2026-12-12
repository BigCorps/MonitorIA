import type {LocalCheckoutScope} from "./local-checkout-scope-policy";
type Point=readonly number[];
type Frozen={polygon:number[][];zoneHash:string;profileId:string};
export type ExpandedCheckout={polygon:number[][];zoneIds:string[];otherTerminals:string[];primary:number[][];profileId:string};
const cross=(a:Point,b:Point,c:Point)=>(b[0]!-a[0]!)*(c[1]!-a[1]!)-(b[1]!-a[1]!)*(c[0]!-a[0]!);
export function checkoutHull(points:readonly Point[]){
 if(points.length<3||points.some(p=>p.length!==2||p.some(n=>!Number.isFinite(n)||n<0||n>1)))return [];
 const sorted=[...new Map(points.map(p=>[p.join(","),[...p]])).values()].sort((a,b)=>a[0]!-b[0]!||a[1]!-b[1]!);
 const chain=(list:number[][])=>{const out:number[][]=[];for(const p of list){while(out.length>=2&&cross(out[out.length-2]!,out.at(-1)!,p)<=0)out.pop();out.push(p);}return out.slice(0,-1);};
 return [...chain(sorted),...chain([...sorted].reverse())];
}
export function expandedCheckout(scopes:readonly LocalCheckoutScope[],frozen:ReadonlyMap<string,Frozen>,clip:{zone_id:string;branch_code:string;terminal_id:string}):ExpandedCheckout|null{
 const primary=frozen.get(clip.zone_id);
 if(!primary||scopes.length<2||scopes.some(s=>s.branchId!==clip.branch_code))return null;
 const owner=scopes.find(s=>s.terminalId===clip.terminal_id&&s.zoneIds.includes(clip.zone_id));
 if(!owner)return null;
 const ids:string[]=[clip.zone_id],otherTerminals:string[]=[];
 for(const s of scopes){
  if(s===owner)continue;
  const matches=s.zoneIds.filter(id=>frozen.get(id)?.profileId===primary.profileId);
  if(matches.length!==1)return null;
  ids.push(matches[0]!);otherTerminals.push(s.terminalId);
 }
 const polygon=checkoutHull(ids.flatMap(id=>frozen.get(id)!.polygon));
 if(polygon.length<3)return null;
 const xs=polygon.map(p=>p[0]!),ys=polygon.map(p=>p[1]!);
 const area=(Math.max(...xs)-Math.min(...xs))*(Math.max(...ys)-Math.min(...ys));
 if(area<=.01||area>.45)return null;
 return {polygon,zoneIds:ids,otherTerminals,primary:primary.polygon,profileId:primary.profileId};
}
