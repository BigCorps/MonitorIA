import { isIP } from "node:net";
import { z } from "zod";

const bounded = (max:number) => z.string().trim().min(1).max(max).refine(s=>!/[\u0000-\u001f\u007f]/.test(s));
const localHost = bounded(253).refine(h=>{
  if(h==="localhost") return true;
  if(isIP(h)!==4) return false;
  const [a,b]=h.split(".").map(Number);
  return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
});
const database = bounded(512).refine(s=>{
  if(/[@?;\r\n]/.test(s)||s.startsWith("\\\\")||s.startsWith("//"))return false;
  return !s.includes(":")||/^[A-Za-z]:[\\/][^:]+$/.test(s);
});
export const Provision=z.object({agentId:z.string().uuid(),branch:z.string().regex(/^[1-9][0-9]{0,9}$/).refine(s=>Number(s)<=2147483647)}).strict();
const Binding=z.object({terminalId:bounded(60),cameraId:z.string().uuid(),zoneId:z.string().uuid()}).strict();
const SessionTerminalMap=z.record(z.string().regex(/^[1-9][0-9]{0,9}$/).refine(s=>Number(s)<=2147483647),bounded(60))
  .refine(m=>Object.keys(m).length>=1&&Object.keys(m).length<=16);
export const Configuration=z.object({
  moduleId:z.string().uuid(), revision:z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  host:localHost,port:z.coerce.number().int().min(1).max(65535),database,
  driver:z.enum(["legacy","modern"]),charset:z.enum(["UTF8","WIN1252","ISO8859_1","NONE"]),
  pollSeconds:z.coerce.number().int().min(10).max(300),
  bindings:z.array(Binding).min(1).max(2),
  sessionTerminalMap:SessionTerminalMap.optional(),
}).strict().refine(c=>new Set(c.bindings.map(b=>b.terminalId)).size===c.bindings.length&&
  new Set(c.bindings.map(b=>b.zoneId)).size===c.bindings.length&&
  new Set(c.bindings.map(b=>b.cameraId)).size===1&&
  (!c.sessionTerminalMap||(new Set(Object.values(c.sessionTerminalMap)).size===c.bindings.length&&
    Object.values(c.sessionTerminalMap).every(t=>c.bindings.some(b=>b.terminalId===t)))));
