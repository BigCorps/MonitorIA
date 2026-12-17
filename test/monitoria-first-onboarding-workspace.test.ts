import assert from "node:assert/strict";
import test from "node:test";
import {createClient} from "@supabase/supabase-js";
import {PGlite} from "@electric-sql/pglite";
import {firstOnboardingWorkspaceId,insertFirstOnboardingWorkspace} from "../src/lib/first-onboarding-workspace";

for (const product of ["standard","vip"]) {
 test(`${product}: concurrent ordinary signup, slug collision and lost response create one original workspace`,async()=>{
  const db=new PGlite();
  const owner="a0000000-0000-4000-8000-000000000001",other="a0000000-0000-4000-8000-000000000002";
  const id=firstOnboardingWorkspaceId(owner);
  assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(firstOnboardingWorkspaceId(owner.toUpperCase()),id);
  assert.notEqual(firstOnboardingWorkspaceId(other),id);
  let reads=0,posts=0,lost=0,release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const client=createClient("https://dummy.supabase.co","synthetic",{
   auth:{persistSession:false,autoRefreshToken:false},
   global:{fetch:async(input,init)=>{
    const url=new URL(String(input)); const method=init?.method??"GET";
    assert.equal(url.pathname,"/rest/v1/organizations");
    if(method==="POST"){
     posts++;
     const body=JSON.parse(String(init?.body));
     assert.equal(body.id,id);
     assert.equal(body.created_by,owner);
     try {
      const rows=(await db.query("INSERT INTO organizations(id,name,slug,created_by) VALUES($1,$2,$3,$4) RETURNING id",[body.id,body.name,body.slug,body.created_by])).rows;
      if(lost===0){lost++;return Response.json({code:"08006",message:"lost response",details:"",hint:""},{status:503});}
      return Response.json(rows[0],{status:201});
     } catch (error) {
      const pg=error as {code:string;message:string};
      return Response.json({code:pg.code,message:pg.message,details:"",hint:""},{status:409});
     }
    }
    assert.equal(method,"GET");
    const idFilter=url.searchParams.get("id")?.slice(3), ownerFilter=url.searchParams.get("created_by")?.slice(3);
    assert.equal(idFilter,id);assert.equal(ownerFilter,owner);
    const rows=(await db.query("SELECT id FROM organizations WHERE id=$1 AND created_by=$2",[idFilter,ownerFilter])).rows;
    if(reads<2){reads++;if(reads===2)release();await barrier;}
    return Response.json(rows);
   }}
  });
  try {
   await db.exec("CREATE TABLE organizations(id uuid PRIMARY KEY,name text NOT NULL,slug text UNIQUE NOT NULL,created_by uuid NOT NULL); CREATE TABLE bootstrap(organization_id uuid PRIMARY KEY); CREATE FUNCTION boot() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO bootstrap VALUES(NEW.id); RETURN NEW; END $$; CREATE TRIGGER boot AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION boot()");
   await db.query("INSERT INTO organizations VALUES(gen_random_uuid(),'Outra empresa','occupied',$1)",[other]);
   const first={name:"Minha empresa",slug:"occupied",created_by:owner};
   const parallel=await Promise.all([insertFirstOnboardingWorkspace(client,first),insertFirstOnboardingWorkspace(client,first)]);
   assert.ok(parallel.every(r=>r.error?.code==="23505")); // existing foreign slug; no false success
   const recovered=await Promise.all([
    insertFirstOnboardingWorkspace(client,{...first,slug:"a"}),
    insertFirstOnboardingWorkspace(client,{...first,slug:"b"}),
   ]);
   assert.ok(recovered.every(r=>!r.error && r.data?.id===id));
   assert.equal(lost,1);
   const rows=(await db.query("SELECT * FROM organizations WHERE created_by=$1",[owner])).rows;
   assert.equal(rows.length,1);
   assert.equal((await db.query("SELECT * FROM bootstrap WHERE organization_id=$1",[id])).rows.length,1);
   const before=posts;
   assert.equal((await insertFirstOnboardingWorkspace(client,{name:"Alteração indevida",slug:"changed",created_by:owner})).data?.id,id);
   assert.equal(posts,before);
   assert.deepEqual((await db.query("SELECT * FROM organizations WHERE created_by=$1",[owner])).rows,rows);
   await db.query("INSERT INTO organizations VALUES(gen_random_uuid(),'Empresa adicional','additional',$1)",[owner]);
   assert.equal((await db.query("SELECT id FROM organizations WHERE created_by=$1",[owner])).rows.length,2);
  } finally {await db.close();}
 });
}
