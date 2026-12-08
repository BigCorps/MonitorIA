import type { z } from "zod";
import type { temporalSchema } from "./inference-temporal";
export type PilotTemporal = z.infer<typeof temporalSchema>;
export type PilotFact={type?:string;observedClass?:string;ruleCode?:string;confidence?:number;windowsWithSupport?:number};
export function interpretPilot(input:{test_status:string;people_peak?:number|null;vehicles_peak?:number|null;facts?:PilotFact[]|null;temporal?:PilotTemporal}):{version:string;headline:string;summary:string;observations:{type:string;description:string;confidence:number;evidence?:PilotTemporal["observations"][number]["evidence"]}[];uncertain:PilotFact[];requiresReview:true;primaryEventType:string|null};
