import {authorizeIntegrationCapture,type AuthorizedIntegrationAssignment,type IntegrationCaptureScope} from "./authorization.js";
import {parseCaptureZone,captureZoneSignature,type CaptureZone} from "./activity-sessions.js";
export type CaptureCamera={id:string;activeProfileId:string|null;monitoringEnabled:boolean;clipEnabled?:boolean;integrationCaptureAssignment?:unknown;integrationCaptureZone?:unknown;integrationCaptures?:unknown};
export type CaptureSelection={key:string;scope:IntegrationCaptureScope;assignment:AuthorizedIntegrationAssignment;zone:CaptureZone;signature:string;multi:boolean};
function overlap(a:CaptureZone,b:CaptureZone){
 const cross=(p:{x:number;y:number},q:typeof p,r:typeof p)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
 const on=(p:{x:number;y:number},q:typeof p,r:typeof p)=>Math.abs(cross(p,q,r))<1e-12&&r.x>=Math.min(p.x,q.x)&&r.x<=Math.max(p.x,q.x)&&r.y>=Math.min(p.y,q.y)&&r.y<=Math.max(p.y,q.y);
 const inside=(p:{x:number;y:number},poly:CaptureZone['polygon'])=>{let yes=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const q=poly[i]!,r=poly[j]!;if((q.y>p.y)!==(r.y>p.y)&&p.x<(r.x-q.x)*(p.y-q.y)/(r.y-q.y)+q.x)yes=!yes;}return yes;};
 for(let i=0;i<a.polygon.length;i++)for(let j=0;j<b.polygon.length;j++){const p=a.polygon[i]!,q=a.polygon[(i+1)%a.polygon.length]!,r=b.polygon[j]!,s=b.polygon[(j+1)%b.polygon.length]!;if(cross(p,q,r)*cross(p,q,s)<0&&cross(r,s,p)*cross(r,s,q)<0||on(p,q,r)||on(p,q,s)||on(r,s,p)||on(r,s,q))return true;}
 return inside(a.polygon[0]!,b.polygon)||inside(b.polygon[0]!,a.polygon);
}
/** Linux-only list support; Windows preserves its singular contract. A malformed
 * or ambiguous list never falls back to a legacy assignment or partial coverage. */
export function resolveIntegrationCaptures(camera:CaptureCamera,enabled:boolean,now=Date.now(),platform=process.platform):CaptureSelection[]{
 if(!camera.monitoringEnabled||camera.clipEnabled!==true||!camera.activeProfileId)return [];
 const multi=platform==='linux'&&camera.integrationCaptures!==undefined;
 const raw=multi?camera.integrationCaptures:[{assignment:camera.integrationCaptureAssignment,zone:camera.integrationCaptureZone}];
 if(!Array.isArray(raw)||!raw.length||raw.length>4)return [];
 const out:CaptureSelection[]=[];
 for(const entry of raw){
  if(!entry||typeof entry!=='object'||multi&&Object.keys(entry).sort().join(',')!=='assignment,zone')return [];
  const a=entry.assignment as AuthorizedIntegrationAssignment|undefined;if(!a)return [];
  const expected={organizationId:a.organizationId,cameraId:camera.id,zoneId:a.zoneId,branchId:a.branchId,terminalId:a.terminalId};
  const auth=authorizeIntegrationCapture({enabled,authenticatedAssignment:a,expected,source:{temporalVideo:true,maximumGapMs:250},nowMs:now});
  const zone=parseCaptureZone(entry.zone,a.zoneId,camera.activeProfileId);if(!auth.allowed||!zone)return [];
  const scope:IntegrationCaptureScope={organizationId:auth.assignment.organizationId,cameraId:auth.assignment.cameraId,zoneId:auth.assignment.zoneId,branchId:auth.assignment.branchId,terminalId:auth.assignment.terminalId};
  if(out.some(x=>x.scope.organizationId!==scope.organizationId||x.assignment.integrationId!==auth.assignment.integrationId||x.scope.zoneId===scope.zoneId||x.scope.branchId===scope.branchId&&x.scope.terminalId===scope.terminalId||overlap(x.zone,zone)))return [];
  const key=multi?JSON.stringify([camera.id,scope.zoneId,scope.branchId,scope.terminalId]):camera.id;
  const signature=JSON.stringify(scope)+captureZoneSignature(zone)+(multi?JSON.stringify([auth.assignment.integrationId,auth.assignment.consentReference,auth.assignment.maxGapMs]):'');
  out.push({key,scope,assignment:auth.assignment,zone,signature,multi});
 }
 return out;
}
export function assignmentForCapture(camera:CaptureCamera|undefined,expected?:IntegrationCaptureScope,platform=process.platform):unknown{
 if(!camera)return undefined;
 if(platform!=='linux'||camera.integrationCaptures===undefined)return camera.integrationCaptureAssignment;
 if(!expected)return undefined;
 const matches=resolveIntegrationCaptures(camera,true,Date.now(),platform).filter(x=>Object.entries(expected).every(([key,value])=>x.scope[key as keyof IntegrationCaptureScope]===value));
 return matches.length===1?matches[0]!.assignment:undefined;
}
