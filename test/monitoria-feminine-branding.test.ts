import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";

/** Fail CI when a new customer-facing string reintroduces masculine MonitorIA. */
function visit(dir:string,violations:string[]){
 for(const d of readdirSync(dir,{withFileTypes:true})){
  if(["node_modules",".next","work","generated"].includes(d.name))continue;
  const file=join(dir,d.name);
  if(d.isDirectory()){visit(file,violations);continue}
  if(!/\.(?:ts|tsx|js|jsx)$/.test(d.name))continue;
  // Meta's Utility v1 is externally approved and must not be edited before v2 approval.
  if(file.replaceAll("\\","/")==="src/avisos/gateway-notification-contract.ts")continue;
  const s=readFileSync(file,"utf8");
  const pattern=/\b(?:o|do|no|pelo|ao|um)\s+MonitorIA\b/gi;
  for(const m of s.matchAll(pattern)){
   const line=s.slice(0,m.index).split("\n").length;
   violations.push(file+":"+line+" — "+m[0]);
  }
 }
}
test("a MonitorIA: todo código web e de mensagens usa feminino, exceto Meta template v1 aprovado",()=>{
 const violations:string[]=[];
 visit("app",violations);visit("src",violations);
 assert.deepEqual(violations,[],"Padronizar como a/da/na/pela/à MonitorIA. Não alterar o template Meta v1 aprovado.");
});
test("o template de WhatsApp aprovado permanece idêntico até a Meta homologar o v2",()=>{
 const template=readFileSync("src/avisos/gateway-notification-contract.ts","utf8");
 assert.match(template,/monitoria_aviso_operacional_v1/);
 assert.match(template,/O MonitorIA identificou um acontecimento correspondente/);
 const rule=readFileSync("AGENTS.md","utf8");
 assert.match(rule,/novo template será no feminino/);
});
