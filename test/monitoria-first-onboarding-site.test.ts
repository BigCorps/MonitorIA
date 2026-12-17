import assert from "node:assert/strict";
import test from "node:test";
import {createClient} from "@supabase/supabase-js";
import {PGlite} from "@electric-sql/pglite";
import {ensureFirstOnboardingSite,firstOnboardingSiteId} from "../src/lib/first-onboarding-site";

test("concurrent first-site requests and lost response preserve one first site, without forbidding later sites",async()=>{
 const db=new PGlite();
 const org="a0000000-0000-4000-8000-000000000001";
 const other="a0000000-0000-4000-8000-000000000002";
 const site=firstOnboardingSiteId(org);
 assert.match(site,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(firstOnboardingSiteId(org.toUpperCase()),site);
 assert.notEqual(firstOnboardingSiteId(other),site);
 let initialReads=0;let posts=0;let lostResponses=0;
 let release!:()=>void;
 const barrier=new Promise<void>(resolve=>{release=resolve;});
 const client=createClient("https://dummy.supabase.co","synthetic",{
  auth:{persistSession:false,autoRefreshToken:false},
  global:{fetch:async(input,init)=>{
   const url=new URL(String(input)); const method=init?.method??"GET";
   assert.equal(url.pathname,"/rest/v1/sites");
   if(method==="POST"){
    const attempt=++posts;
    assert.match(new Headers(init?.headers).get("prefer")??"",/resolution=ignore-duplicates/);
    assert.equal(url.searchParams.get("on_conflict"),"id");
    const body=JSON.parse(String(init?.body));
    assert.equal(body.id,site);
    await db.query("INSERT INTO sites(id,organization_id,name,timezone) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING",[body.id,body.organization_id,body.name,body.timezone]);
    if(attempt===1){lostResponses++;return new Response(JSON.stringify({code:"08006",message:"lost response",details:"",hint:""}),{status:503});}
    return new Response(null,{status:201});
   }
   assert.equal(method,"GET");
   const orgFilter=url.searchParams.get("organization_id")?.slice(3);
   const idFilter=url.searchParams.get("id")?.slice(3);
   const rows=idFilter
    ? (await db.query("SELECT id FROM sites WHERE organization_id=$1 AND id=$2",[orgFilter,idFilter])).rows
    : (await db.query("SELECT id FROM sites WHERE organization_id=$1 LIMIT 1",[orgFilter])).rows;
   if(!idFilter && initialReads<2){initialReads++;if(initialReads===2)release();await barrier;}
   return Response.json(rows);
  }}
 });
 try {
  await db.exec("CREATE TABLE sites(id uuid PRIMARY KEY,organization_id uuid NOT NULL,name text NOT NULL,timezone text NOT NULL)");
  const first={organization_id:org,name:"Loja",timezone:"America/Sao_Paulo"};
  const results=await Promise.all([ensureFirstOnboardingSite(client,first),ensureFirstOnboardingSite(client,first)]);
  assert.deepEqual(results,[{error:null},{error:null}]);
  assert.equal(posts,2);
  assert.equal(lostResponses,1);
  assert.deepEqual((await db.query("SELECT id,name,timezone FROM sites WHERE organization_id=$1",[org])).rows,[{id:site,name:"Loja",timezone:"America/Sao_Paulo"}]);
  assert.equal((await ensureFirstOnboardingSite(client,{...first,name:"Nome alterado",timezone:"UTC"})).error,null);
  assert.equal(posts,2); // retry never modifies the existing site
  await db.query("INSERT INTO sites VALUES(gen_random_uuid(),$1,'Loja','UTC')",[org]);
  assert.equal((await db.query<{n:number}>("SELECT count(*)::int n FROM sites WHERE organization_id=$1",[org])).rows[0].n,2);
  await db.query("INSERT INTO sites VALUES(gen_random_uuid(),$1,'Local legado','UTC')",[other]);
  assert.equal((await ensureFirstOnboardingSite(client,{...first,organization_id:other})).error,null);
  assert.equal(posts,2); // an existing non-deterministic legacy site is untouched
 } finally {await db.close();}
});
