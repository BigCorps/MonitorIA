type Notification = {name:string;company:string;email:string;whatsapp:string;grade:string;cameras:string;goal:string;id:string};
/** Alerta interno opcional. Falha de e-mail não desfaz o lead gravado. */
export async function notifyQualificationLead(input:Notification){
 const apiKey=process.env.RESEND_API_KEY?.trim();
 const from=process.env.RESEND_FROM?.trim();
 const to=process.env.MONITORIA_QUALIFICATION_ALERT_EMAIL?.trim();
 if(!apiKey||!from||!to)return false;
 const lines=[
  "Novo lead qualificado MonitorIA", "Prioridade: "+input.grade, "Empresa: "+input.company,
  "Contato: "+input.name,"Email: "+input.email,"WhatsApp: "+input.whatsapp,
  "Cameras: "+input.cameras,"Objetivo: "+input.goal,"ID: "+input.id,
  "Carteira: https://monitoria.cam/dashboard/admin/customers/qualifications"
 ];
 try {
  const response=await fetch("https://api.resend.com/emails",{
   method:"POST",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json"},
   body:JSON.stringify({from,to:[to],subject:"[MonitorIA] Lead "+input.grade+" — "+input.company,text:lines.join("\n")}),
   signal:AbortSignal.timeout(4500),
  });
  if(!response.ok)console.error("qualification_notify_http",response.status);
  return response.ok;
 } catch {console.error("qualification_notify_failed");return false;}
}
