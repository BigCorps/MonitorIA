import test from "node:test";
import assert from "node:assert/strict";
import {suggestFromHistory} from "../src/pdv-legal/purchase-mappings";
import {purchaseDraftSchema} from "../src/pdv-legal/purchase-draft";
import type {Purchase,PurchaseLine} from "../src/pdv-legal/purchase-xml";
const line:PurchaseLine={position:"1",supplierCode:"940",description:"APAR. BIC COMFORT 3 AZUL C/12",ean:"SEM GTIN",taxEan:"SEM GTIN",unit:"CR",taxUnit:"CR",quantity:1,taxQuantity:1,gross:51,discount:0,freight:0,insurance:0,other:0,ncm:"82121020",cfop:"5102"};
const purchase:Purchase={key:"1".repeat(44),supplier:"Fornecedor fictício",supplierTaxId:"1".repeat(14),recipientTaxId:"2".repeat(14),number:"1",lines:[line]};
const entry={supplierTaxId:purchase.supplierTaxId,line,productCode:"123",factor:"12"};
test("reuse confirmed supplier/product/package even without GTIN",()=>assert.deepEqual(suggestFromHistory(purchase,line,[entry]),{productCode:"123",factor:"12"}));
test("never apply old factor to a changed package or other supplier",()=>{
 assert.equal(suggestFromHistory(purchase,{...line,description:"APAR. BIC COMFORT 3 AZUL C/6"},[entry]),null);
 assert.equal(suggestFromHistory({...purchase,supplierTaxId:"3".repeat(14)},line,[entry]),null);
});
test("ambiguous historical decisions require review",()=>assert.equal(suggestFromHistory(purchase,line,[entry,{...entry,factor:"6"}]),null));
test("approval needs branch, association and valid factor",()=>{
 const d={purchase,branchCode:"",revision:0,decisions:[{position:"1",productCode:"",factor:"12",approved:true}]};
 assert.equal(purchaseDraftSchema.safeParse(d).success,false);
 assert.equal(purchaseDraftSchema.safeParse({...d,branchCode:"37766",decisions:[{...d.decisions[0],productCode:"123"}]}).success,true);
 assert.equal(purchaseDraftSchema.safeParse({...d,decisions:[{...d.decisions[0],approved:false,factor:"-1"}]}).success,false);
});

test("allocation never exceeds converted purchase or repeats a branch",()=>{
 const d={purchase,branchCode:"37766",revision:0,decisions:[{position:"1",productCode:"123",factor:"12",approved:true,allocations:[{branchCode:"37766",quantity:7},{branchCode:"37651",quantity:5}]}]};
 assert.equal(purchaseDraftSchema.safeParse(d).success,true);
 const changed=(allocations:{branchCode:string;quantity:number}[],approved=true)=>({...d,decisions:[{...d.decisions[0],approved,allocations}]});
 assert.equal(purchaseDraftSchema.safeParse(changed([{branchCode:"37766",quantity:13}],false)).success,false);
 assert.equal(purchaseDraftSchema.safeParse(changed([{branchCode:"37766",quantity:6},{branchCode:"37766",quantity:6}])).success,false);
 assert.equal(purchaseDraftSchema.safeParse(changed([{branchCode:"37766",quantity:7}])).success,false);
 assert.equal(purchaseDraftSchema.safeParse(changed([{branchCode:"37766",quantity:7}],false)).success,true);
});
test("new product stays pending and cannot be approved as existing",()=>{
 const d={purchase,branchCode:"37766",revision:0,decisions:[{position:"1",productCode:"",factor:"12",approved:false,newProduct:true}]};
 assert.equal(purchaseDraftSchema.safeParse(d).success,true);
 assert.equal(purchaseDraftSchema.safeParse({...d,decisions:[{...d.decisions[0],approved:true}]}).success,false);
 assert.equal(purchaseDraftSchema.safeParse({...d,decisions:[{...d.decisions[0],productCode:"123"}]}).success,false);
});
