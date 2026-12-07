import test from "node:test";
import assert from "node:assert/strict";
import {suggestedFactor,basicCost,type PurchaseLine} from "../src/pdv-legal/purchase-xml";
function line(overrides:Partial<PurchaseLine>):PurchaseLine{return {position:"1",supplierCode:"test",description:"Produto",ean:"SEM GTIN",taxEan:"SEM GTIN",unit:"UN",taxUnit:"UN",quantity:1,taxQuantity:1,gross:12,discount:0,freight:0,insurance:0,other:0,ncm:"",cfop:"",...overrides};}
test("UN already converted: do not multiply by package description",()=>{const l=line({description:"CX-30UN QTD. 1.00 CX",quantity:30,taxQuantity:30,gross:323.70});assert.equal(suggestedFactor(l),1);assert.equal(basicCost(l,1),10.79);});
test("DZ and CR remain suggestions",()=>{assert.equal(suggestedFactor(line({unit:"DZ",taxUnit:"DZ"})),12);assert.equal(suggestedFactor(line({unit:"CR",taxUnit:"CR",description:"APAR. C/12"})),12);assert.equal(suggestedFactor(line({unit:"CR",taxUnit:"CR"})),null);});
test("CX by net weight and item mass",()=>{const l=line({unit:"CX",taxUnit:"KG",quantity:2,taxQuantity:7.2,description:"ARROZ C/ COUVE 300G",gross:221.33});assert.equal(suggestedFactor(l),12);assert.ok(Math.abs(basicCost(l,12)!-9.222083333333334)<1e-9);});
test("discount and other explicit charges",()=>{const l=line({unit:"CX",taxUnit:"KG",taxQuantity:2.52,description:"APRESUNTADO 180G",gross:76.44,discount:3.81});assert.equal(suggestedFactor(l),14);assert.ok(Math.abs(basicCost(l,14)!-72.63/14)<1e-9);assert.equal(basicCost(l,0),null);});
test("unknown boxes never default to 12",()=>{assert.equal(suggestedFactor(line({unit:"CX",taxUnit:"CX"})),null);});
test("hyphenated weight and ambiguous weight descriptions",()=>{const l=line({unit:"CX",taxUnit:"KG",quantity:1,taxQuantity:4.8,description:"ISCA TEMPURA AURORA-600G"});assert.equal(suggestedFactor(l),8);assert.equal(suggestedFactor({...l,description:"ISCA 600G - 300G"}),null);assert.equal(suggestedFactor({...l,description:"ISCA TEMPURA"}),null);});
