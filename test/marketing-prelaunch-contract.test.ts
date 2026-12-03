import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read=(p:string)=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("landing não publica fatura ilustrativa e encaminha consulta comercial",()=>{
 const copy=read("src/lib/landing-content.ts");
 const commerce=read("src/components/landing/commerce.tsx");
 assert.doesNotMatch(copy + commerce,/invoiceExample|R\$ 309,60|R\$ 305,60|R\$ 37,90/);
 assert.match(commerce,/Valores sob consulta/);
 assert.match(copy,/Consultar valores pelo WhatsApp/);
});
test("política de privacidade não insinua recurso de leitura de placas",()=>{
 const policy=read("app/privacidade/page.tsx");
 assert.match(policy,/não realiza leitura automática/);
 assert.doesNotMatch(policy,/Recursos específicos de placa, quando/);
});
