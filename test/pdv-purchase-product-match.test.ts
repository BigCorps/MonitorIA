import test from "node:test";
import assert from "node:assert/strict";
import {exactPurchaseMatches,namePurchaseSuggestions} from "../src/pdv-legal/purchase-product-match";
import type {PurchaseLine} from "../src/pdv-legal/purchase-xml";
const line:PurchaseLine={position:"1",supplierCode:"A",description:"SABONETE LUX LAVANDA 85 G",ean:"7891234567890",taxEan:"SEM GTIN",unit:"DZ",taxUnit:"UN",quantity:1,taxQuantity:12,gross:25.2,discount:0,freight:0,insurance:0,other:0,ncm:"",cfop:""};
const products=[{code:"1",name:"Sabonete Lux Lavanda 85g",ean:"07891234567890",unit:"UN"},{code:"2",name:"Sabonete Lux Lavanda 90g",ean:"7891234567891",unit:"UN"},{code:"3",name:"Sabonete Lux Orquídea 85g",ean:"7891234567892",unit:"UN"}];
test("GTIN comparison handles zero padding and refuses missing GTIN",()=>{
 assert.deepEqual(exactPurchaseMatches(line,products).map(x=>x.code),["1"]);
 assert.equal(exactPurchaseMatches({...line,ean:"SEM GTIN"},products).length,0);
});
test("multiple barcode matches remain ambiguous",()=>assert.equal(exactPurchaseMatches(line,[...products,{...products[0]!,code:"4"}]).length,2));
test("name suggestions rank matching description and reject conflicting weight",()=>{
 const result=namePurchaseSuggestions(line,products);
 assert.equal(result[0]?.code,"1");
 assert.ok(!result.some(p=>p.code==="2"));
});
