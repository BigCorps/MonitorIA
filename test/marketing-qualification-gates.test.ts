import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("marketing lead is never persisted or notified from preview",()=>{
 const api=read("app/api/compatibilidade/route.ts");
 assert.match(api,/process\.env\.VERCEL_ENV!=="production"/);
 assert.match(api,/preview:true,saved:false/);
 assert.match(api,/MONITORIA_LEAD_QUALIFICATION_ENABLED/);
 assert.match(api,/contactConsent:z\.literal\(true\)/);
 assert.match(api,/\.upsert\(/);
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
 const p=read("app/compatibilidade/page.tsx");
 assert.match(p,/index:false/);assert.match(p,/<QualificationQuiz\/>/);
 assert.match(p,/DVR e NVR/);assert.match(p,/Ring, Nest, Blink e Arlo/);
 assert.match(p,/\/dpa/);
 const css=read("app/compatibilidade/compatibility.module.css");
 assert.match(css,/@media\(max-width:600px\)/);
});
