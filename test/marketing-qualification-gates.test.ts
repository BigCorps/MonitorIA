import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("marketing lead is never persisted or notified from preview",()=>{
 const api=read("app/api/compatibilidade/route.ts");
 assert.match(api,/process\.env\.VERCEL_ENV!=="production"/);
 assert.match(api,/preview:true,saved:false/);
 assert.match(api,/MONITORIA_LEAD_QUALIFICATION_ENABLED/);
 assert.match(api,/preview:false,saved:false,pending:true/);
 assert.match(api,/contactConsent:z\.literal\(true\)/);
 assert.match(api,/\.insert\(/);
 assert.match(api,/sales_operators/);
 assert.match(api,/\.eq\("active",true\)/);
 assert.match(api,/\.order\("created_at",\{ascending:true\}\)/);
 assert.match(api,/submission_id/);
 assert.match(api,/error\?\.code==="23505"/);
 assert.match(api,/isValidAnswers/);
});
test("quiz has explicit consent, four outcomes and Lead only after confirmed save",()=>{
 const jsx=read("app/compatibilidade/qualification-quiz.tsx");
 assert.match(jsx,/questions\.map|current\.options\.map/);
 assert.match(jsx,/contactConsent:consent/);
 assert.match(jsx,/output\.saved&&!output\.preview/);
 assert.match(jsx,/measureMetaAdsLeadOnce/);
 assert.match(jsx,/\/vip\/landing#contato/);
 assert.match(jsx,/\/login\?criar=1/);
 assert.match(jsx,/PRÉVIA DE TESTE/);
});
test("ads page: noindex, no fictional customer, requirements and privacy",()=>{
 const p=read("app/teste/page.tsx");
 assert.match(p,/index:false/);assert.match(p,/<QualificationQuiz\/>/);
 assert.match(p,/DVR e NVR/);assert.match(p,/Ring, Nest, Blink e Arlo/);
 assert.match(p,/\/dpa/);
 const css=read("app/compatibilidade/compatibility.module.css");
 assert.match(css,/@media\(max-width:600px\)/);
});

test("GrowX usa destinatário VIP e Resend sem um segundo e-mail de ambiente",()=>{
 const notification=read("src/lib/marketing-lead-notification.ts");
 assert.match(notification,/RESEND_API_KEY/);
 assert.match(notification,/RESEND_FROM/);
 assert.match(notification,/api\.resend\.com\/emails/);
 assert.match(notification,/sellerEmail/);
 assert.match(notification,/to: input\.email/);
 assert.match(notification,/Prioridade|Classificação/);
 assert.doesNotMatch(notification,/MONITORIA_QUALIFICATION_ALERT_EMAIL/);
 const api=read("app/api/compatibilidade/route.ts");
 assert.match(api,/notifyQualificationLead/);
 assert.match(api,/deliveries\.seller/);
 assert.match(api,/deliveries\.lead/);
});

test("URL de anúncios e SEO: VIP público indexável só em produção",()=>{
 const proxy=read("proxy.ts");
 assert.match(proxy,/pathname === "\/compatibilidade"/);
 assert.match(proxy,/pathname = "\/teste"/);
 assert.match(proxy,/NextResponse.redirect\(destination, 308\)/);
 const vip=read("app/vip/landing/page.tsx");
 assert.match(vip,/index: process.env.VERCEL_ENV === "production"/);
 assert.match(read("app/vip/layout.tsx"),/index: false/);
 assert.match(read("app/vip-sitemap.xml/route.ts"),/vipConfig.url/);
 const landing=read("app/teste/page.tsx");
 assert.match(landing,/canonical:"https:\/\/monitoria.cam\/teste"/);
 assert.match(landing,/Windows ou Linux/);
 assert.doesNotMatch(landing,/Windows 10|x64|ARM64|ONVIF|RTSP/);
});
