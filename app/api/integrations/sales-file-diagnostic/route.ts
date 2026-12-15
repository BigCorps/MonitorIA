import {NextResponse} from "next/server";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {diagnoseSalesCsv,MAX_CSV_BYTES} from "@/src/pdv/csv-sales-diagnostic";

const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
 try{
  const origin=request.headers.get("origin");
  if(!origin||origin!==new URL(request.url).origin)return reply({message:"Origem inválida."},403);
  const user=await getAuthenticatedUser();
  if(!user)return reply({message:"Entre na sua conta novamente."},401);
  const org=await getCurrentOrganization(user.id);
  if(!org||!["owner","admin"].includes(org.role))return reply({message:"Somente administradores da empresa podem enviar o diagnóstico."},403);
  const size=Number(request.headers.get("content-length"));
  if(!Number.isSafeInteger(size)||size<=0||size>MAX_CSV_BYTES+16000)return reply({message:"O arquivo excede o limite de 750 KB."},413);
  const form=await request.formData();
  const provider=form.get("provider"),file=form.get("file");
  if(typeof provider!=="string"||!provider.trim()||provider.trim().length>120||!(file instanceof File)||!file.size||file.size>MAX_CSV_BYTES||!/\.csv$/i.test(file.name))return reply({message:"Informe o sistema e um CSV válido de até 750 KB."},400);
  let report:ReturnType<typeof diagnoseSalesCsv>;
  try{report=diagnoseSalesCsv(new Uint8Array(await file.arrayBuffer()));}
  catch(e){return reply({message:e instanceof Error?e.message:"CSV inválido."},400);}
  // Persist only the structural diagnostic; no rows, filenames, card/customer data or raw CSV.
  const details=JSON.stringify({version:1,kind:"csv_sales_diagnostic",encoding:report.encoding,delimiter:report.delimiter,headerRow:report.headerRow,rows:report.rows,columns:report.columns,fields:report.fields.map(f=>({key:f.key,state:f.state,nonEmpty:f.nonEmpty,columns:f.columns})),blocking:report.blocking,warnings:report.warnings});
  const {data,error}=await createAdminClient().from("integration_requests").insert({organization_id:org.id,requested_by_user_id:user.id,requester_email:user.email,systems:["other_system"],other_system:provider.trim(),integration_access:"no_access",business_type:"other",use_cases:["quantity_mismatch","evidence_clip"],status:"new",details}).select("id").single();
  if(error||!data)return reply({message:"Não foi possível registrar o diagnóstico. Tente novamente."},503);
  return reply({requestId:String(data.id)});
 }catch{return reply({message:"Não foi possível registrar o diagnóstico. Tente novamente."},400);}
}
