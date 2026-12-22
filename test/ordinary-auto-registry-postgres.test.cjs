const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {randomUUID}=require('node:crypto');

test('VM enrollment is scoped, expiring, and revoked on a fiscal binding',async()=>{
 const db=new PGlite();
 try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private;
    create function private.require_monitoria_service_role() returns void language plpgsql as $$ begin return; end $$;
    create table private.nonces(vm text, nonce text, primary key(vm,nonce));
    create function private.consume_cloud_provisioner_nonce(p_vm text,p_nonce text) returns void language sql as $$
      insert into private.nonces values(p_vm,p_nonce)
    $$;
    create table organizations(id uuid primary key);
    create table agents(id uuid primary key, organization_id uuid, site_id uuid, platform text, status text);
    create table cameras(id uuid primary key, organization_id uuid, site_id uuid, pairing_status text);
    create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
    create table camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean);
    create table pdv_legal_camera_bindings(camera_id uuid);
    create table agent_pdv_terminals(camera_id uuid);
    create table public.cloud_assisted_requests(id uuid primary key,organization_id uuid,agent_id uuid,camera_id uuid,state text);
    create table private.cloud_assisted_installations(id uuid primary key,request_id uuid,organization_id uuid,agent_id uuid,site_id uuid,verified_at timestamptz);
    create table private.cloud_provisioner_jobs(id uuid primary key,installation_id uuid,request_id uuid,organization_id uuid,operation text,state text,vm_id text,result jsonb,finished_at timestamptz);
  `);
  await db.exec(readFileSync('supabase/changes/ordinary_market_auto_registry.sql','utf8'));
  const org=randomUUID(),agent=randomUUID(),camera=randomUUID(),site=randomUUID(),installation=randomUUID(),request=randomUUID();
  const scope={installationId:installation,organizationId:org,agentId:agent,cameraId:camera};
  await db.query('insert into organizations values ($1)',[org]);
  await db.query("insert into agents values ($1,$2,$3,'linux','online')",[agent,org,site]);
  await db.query("insert into cameras values ($1,$2,$3,'paired')",[camera,org,site]);
  await db.query('insert into agent_cameras values ($1,$2,true)',[agent,camera]);
  await db.query('insert into camera_entitlements values ($1,$2,true)',[camera,org]);
  await db.query("insert into cloud_assisted_requests values ($1,$2,$3,$4,'pronto')",[request,org,agent,camera]);
  await db.query('insert into private.cloud_assisted_installations values ($1,$2,$3,$4,$5,now())',[installation,request,org,agent,site]);
  await db.query("insert into private.cloud_provisioner_jobs values ($1,$2,$3,$4,'verify','succeeded','vm-a','{\"runtimeActive\":true}',now())",[randomUUID(),installation,request,org]);
  const digest='a'.repeat(64);
  const reconcile=async(vm,ready,nonce=randomUUID())=>(await db.query('select public.ordinary_auto_reconcile($1,$2,$3::jsonb) as data',[vm,nonce,JSON.stringify(ready)])).rows[0].data;
  const lookup=async()=>(await db.query('select public.ordinary_auto_lookup($1,null,null,null) as data',[digest])).rows[0].data;
  assert.deepEqual(await reconcile('vm-b',[{...scope,digest}]),[]);
  assert.equal(await lookup(),null);
  assert.deepEqual(await reconcile('vm-a',[]),[scope]);
  assert.equal(await lookup(),null);
  await reconcile('vm-a',[{...scope,agentId:randomUUID(),digest}]);
  assert.equal(await lookup(),null);
  await reconcile('vm-a',[{...scope,digest}]);
  assert.deepEqual(await lookup(),{organizationId:org,agentId:agent,cameraId:camera});
  const nonce=randomUUID(); await reconcile('vm-a',[],nonce);
  assert.equal(await lookup(),null);
  await assert.rejects(reconcile('vm-a',[],nonce));
  await reconcile('vm-a',[{...scope,digest}]);
  await db.query('insert into agent_pdv_terminals values($1)',[camera]);
  assert.equal(await lookup(),null);
  assert.deepEqual(await reconcile('vm-a',[{...scope,digest}]),[]);
  await db.exec('delete from agent_pdv_terminals');
  await db.query('insert into pdv_legal_camera_bindings values($1)',[camera]);
  assert.equal(await lookup(),null);
  await db.exec('delete from pdv_legal_camera_bindings; update private.ordinary_auto_registry set expires_at=now()');
  assert.equal(await lookup(),null);
  for(const role of ['anon','authenticated']){
    const row=(await db.query("select has_function_privilege($1,'public.ordinary_auto_reconcile(text,text,jsonb)','execute') as allowed",[role])).rows[0];
    assert.equal(row.allowed,false);
  }
 } finally {await db.close();}
});
