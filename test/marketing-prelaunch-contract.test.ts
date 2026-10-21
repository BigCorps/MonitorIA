import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read=(p:string)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("fatura ilustrativa bate com arredondamento por câmera",()=>{
 const copy=read("src/lib/landing-content.ts");
 assert.match(copy,/subtotal: "R\\$ 309,60"/);
 assert.match(copy,/discount: "R\\$ 4,00"/);
 assert.match(copy,/total: "R\\$ 305,60"/);
 assert.equal((copy.match(/value: "R\\$ 37,90"/g)||[]).length,2);
 assert.doesNotMatch(copy,/acessivel|R\\$ 305,61/);
});
test("política de privacidade não insinua recurso de leitura de placas",()=>{
 const policy=read("app/privacidade/page.tsx");
 assert.match(policy,/não realiza leitura automática/);
 assert.doesNotMatch(policy,/Recursos específicos de placa, quando/);
});
