import { isolatedInferencePreview, HOMOLOG_DATABASE, previewGateway } from "@/src/inference-homolog/preview";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if(!isolatedInferencePreview()) return new Response(null,{status:404});
  const authorization = request.headers.get("authorization") ?? "";
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) return new Response(null,{status:401});
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null,{status:415});
  const body=await request.arrayBuffer();
  if(body.byteLength>262144) return new Response(null,{status:413});
  return previewGateway(HOMOLOG_DATABASE+"/pilot-telemetry",{
    method:"POST",headers:{"content-type":"application/json","x-monitoria-station-authorization":authorization},body,
  });
}
