import {serveRubiRescue} from "@/src/pdv-legal/rubi-rescue-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{eventId:string;index:string}>};
export async function GET(request:Request,context:Context){return serveRubiRescue(request,await context.params);}
export async function HEAD(request:Request,context:Context){return serveRubiRescue(request,await context.params);}
