import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {v4FinalSchema} from "./local-pdv-v4-policy";
const pass=z.object({count:z.number().int().min(0).max(100).nullable(),observed:z.number().int().min(0).max(100).nullable().optional()});
const jointSchema=z.object({stage:z.number().int().min(1).max(3),reports:z.array(pass).min(1).max(3),final:v4FinalSchema});
const schema=z.object({possibleItems:z.number().int().min(1).max(100).nullable(),limited:z.boolean(),stage:z.union([z.literal(1),z.literal(2),z.literal(3)]).nullable(),matched:z.boolean(),thirdPending:z.boolean(),joint:jointSchema.optional(),jointFailed:z.boolean().optional()});
export type SequentialVisualResolution=z.infer<typeof schema>;
export async function loadSequentialVisualResolution(db:SupabaseClient,org:string,moduleId:string,terminalId:string,saleId:string):Promise<SequentialVisualResolution|null>{
 try{
  const row=await db.rpc("pdv_local_visual_resolution_v1",{p_org:org,p_module:moduleId,p_terminal:terminalId,p_sale:saleId}).abortSignal(AbortSignal.timeout(3000));
  const parsed=schema.safeParse(row.data);return !row.error&&parsed.success?parsed.data:null;
 }catch{return null;}
}
