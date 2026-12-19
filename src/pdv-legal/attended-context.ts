import {z} from "zod";
import {pdvModulePolicy} from "./module-policy";
export type PdvPoint=Readonly<{x:number;y:number}>;
const boundsSchema=z.object({left:z.number().finite().min(0).max(1),top:z.number().finite().min(0).max(1),right:z.number().finite().min(0).max(1),bottom:z.number().finite().min(0).max(1)}).strict().refine(b=>b.right-b.left>=.05&&b.bottom-b.top>=.05&&(b.right-b.left)*(b.bottom-b.top)<=.4);
export type AttendedBounds=z.infer<typeof boundsSchema>;
const configSchema=z.object({version:z.literal(1),profileId:z.string().uuid(),cameraId:z.string().uuid(),moduleId:z.string().uuid(),terminalId:z.string().regex(/^[1-9]\d{0,9}$/),zoneId:z.string().uuid(),effectiveFrom:z.string().datetime({offset:true}),effectiveUntil:z.string().datetime({offset:true}).optional(),bounds:boundsSchema}).strict();
type Scope={profileId:string;cameraId:string;zoneId:string;terminalId:string;startedAt:string;localReceipt?:{moduleId:string}};
export function selectAttendedBounds(metadata:unknown,scope:Scope):AttendedBounds|null{
 if(!scope.localReceipt||!metadata||typeof metadata!=="object")return null;
 const configs=pdvModulePolicy(metadata,scope.localReceipt.moduleId,scope.cameraId)?.pdvAttendedContexts;
 const checked=z.array(configSchema).max(16).safeParse(configs);
 if(!checked.success)return null;
 const when=Date.parse(scope.startedAt);
 const selected=checked.data.filter(p=>p.profileId===scope.profileId&&p.cameraId===scope.cameraId&&p.moduleId===scope.localReceipt?.moduleId&&p.zoneId===scope.zoneId&&p.terminalId===scope.terminalId&&Date.parse(p.effectiveFrom)<=when&&(!p.effectiveUntil||when<Date.parse(p.effectiveUntil)));
 return selected.length===1?selected[0]!.bounds:null;
}
export function attendedContextPolygon(bounds:AttendedBounds,primary:readonly PdvPoint[],peers:readonly (readonly PdvPoint[])[]):PdvPoint[]|null{
 const b=boundsSchema.safeParse(bounds);if(!b.success||primary.length<3)return null;
 const {left,top,right,bottom}=b.data;
 if(!primary.every(p=>p.x>=left&&p.x<=right&&p.y>=top&&p.y<=bottom))return null;
 // Conservative separation by bounding boxes, not an inferred camera split.
 // Missing or invalid peer polygons are handled by the caller; no overlap.
 for(const p of peers){
  if(p.length<3||!p.every(v=>Number.isFinite(v.x)&&Number.isFinite(v.y)&&v.x>=0&&v.x<=1&&v.y>=0&&v.y<=1))return null;
  if(!(Math.max(...p.map(v=>v.x))<left||Math.min(...p.map(v=>v.x))>right||Math.max(...p.map(v=>v.y))<top||Math.min(...p.map(v=>v.y))>bottom))return null;
 }
 return [{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
}
export function normalizedAttention(primary:readonly PdvPoint[],context:readonly PdvPoint[]):PdvPoint[]{
 const left=Math.min(...context.map(p=>p.x)),top=Math.min(...context.map(p=>p.y)),w=Math.max(...context.map(p=>p.x))-left,h=Math.max(...context.map(p=>p.y))-top;
 return primary.map(p=>({x:Number(((p.x-left)/w).toFixed(4)),y:Number(((p.y-top)/h).toFixed(4))}));
}
