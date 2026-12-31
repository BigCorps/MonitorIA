import {serveRubiSessionPair} from "@/src/pdv-legal/rubi-panel-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{sessionId:string;revision:string;role:string}>};
export async function GET(request:Request,context:Context){return serveRubiSessionPair(request,await context.params);}
export async function HEAD(request:Request,context:Context){return serveRubiSessionPair(request,await context.params);}
