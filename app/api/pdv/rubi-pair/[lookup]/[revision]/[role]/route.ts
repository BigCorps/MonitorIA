import {serveRubiPanelPair} from "@/src/pdv-legal/rubi-panel-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{lookup:string;revision:string;role:string}>};
export async function GET(request:Request,context:Context){return serveRubiPanelPair(request,await context.params);}
export async function HEAD(request:Request,context:Context){return serveRubiPanelPair(request,await context.params);}
