import test from "node:test";
import assert from "node:assert/strict";
import {webhookV1} from "../src/pdv/webhook-v1-contract";
function fixture(){
 return {schema_version:"1.0",event_id:"evt-1",event:"sale.started",occurred_at:"2026-12-09T12:00:00-03:00",revision:1,store_id:"test-store",terminal_id:"terminal-01",sale:{id:"sale-1",started_at:"2026-12-09T12:00:00-03:00",completed_at:null,cancelled_at:null,abandoned_at:null,status:"open",currency:"BRL",total_amount:0,total_quantity:0,items:[],payments:[]}};
}
test("accepts started sale snapshot",()=>assert.equal(webhookV1.safeParse(fixture()).success,true));
test("declined payment is not cancellation",()=>{
 const e=fixture();
 const x={...e,event:"payment.updated",revision:2,sale:{...e.sale,status:"pending_payment",payments:[{id:"attempt-1",method:"pix",status:"declined",amount:100,refunded_amount:0,paid_at:null}]}};
 assert.equal(webhookV1.safeParse(x).success,true);
 assert.equal(webhookV1.safeParse({...x,event:"sale.cancelled"}).success,false);
});
test("requires separate explicit abandoned time",()=>{
 const e=fixture();
 assert.equal(webhookV1.safeParse({...e,event:"sale.abandoned",sale:{...e.sale,status:"abandoned"}}).success,false);
 assert.equal(webhookV1.safeParse({...e,event:"sale.abandoned",sale:{...e.sale,status:"abandoned",abandoned_at:e.occurred_at}}).success,true);
});
test("rejects undeclared fields and missing terminal",()=>{
 const e=fixture();
 assert.equal(webhookV1.safeParse({...e,consumer_cpf:"example"}).success,false);
 assert.equal(webhookV1.safeParse({...e,terminal_id:undefined}).success,false);
});
test("requires actual approved payment and completion time",()=>{
 const e=fixture();
 assert.equal(webhookV1.safeParse({...e,event:"sale.completed",sale:{...e.sale,status:"paid",completed_at:e.occurred_at}}).success,false);
});
