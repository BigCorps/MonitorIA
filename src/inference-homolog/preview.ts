export const HOMOLOG_DATABASE = "https://mmbsduknxpryupaftssf.supabase.co";

export function isolatedInferencePreview() {
  return process.env.MONITORIA_INFERENCE_HOMOLOG_ONLY === "1" &&
    process.env.VERCEL_ENV === "preview" &&
    process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/,"") === HOMOLOG_DATABASE;
}

export async function previewGateway(input: RequestInfo | URL, init?: RequestInit) {
  if (!isolatedInferencePreview()) throw Error("inference_homolog_scope");
  const credential=process.env.MONITORIA_INFERENCE_GATEWAY_TOKEN;
  if (!credential || !/^[A-Za-z0-9_-]{43}$/.test(credential)) throw Error("inference_homolog_gateway");
  const request=new Request(input,init);
  const target=new URL(request.url);
  if (target.origin!==HOMOLOG_DATABASE) throw Error("inference_homolog_origin");
  const headers=new Headers(request.headers);
  headers.delete("authorization");
  headers.delete("apikey");
  headers.set("x-monitoria-pilot-gateway",credential);
  return fetch(HOMOLOG_DATABASE+"/functions/v1/inference-homolog-gateway"+target.pathname+target.search,{
    method:request.method,headers,body:request.body ? await request.arrayBuffer():undefined,redirect:"error",
  });
}
