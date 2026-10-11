import json,uuid,importlib.util
from pathlib import Path
import psycopg
root=Path(__file__).resolve().parents[3];out=root/'work/real-smoke';users=json.loads((out/'auth-fixtures.json').read_text());uid=lambda n:f'20000000-0000-4000-8000-{n:012d}'
fixture={}
with psycopg.connect(host=str(out/'socket'),dbname='postgres',user='postgres',autocommit=False) as c:
 for i,label in enumerate(['standard','vip'],1):
  org,site,cam,profile=map(uid,[i*100,i*100+1,i*100+2,i*100+3]);user=users[label]['id']
  c.execute('insert into organizations(id,name,slug,created_by) values(%s,%s,%s,%s)',[org,'Synthetic '+label,'synthetic-'+label,user])
  c.execute("insert into organization_members(organization_id,user_id,role) values(%s,%s,'owner') on conflict do nothing",[org,user])
  c.execute('update private.user_auth_preferences set require_mfa=true where user_id=%s',[user])
  revoked=users['revoked-'+label]['id'];c.execute("insert into organization_members(organization_id,user_id,role) values(%s,%s,'viewer')",[org,revoked]);c.execute('delete from organization_members where organization_id=%s and user_id=%s',[org,revoked])
  c.execute('insert into sites(id,organization_id,name) values(%s,%s,%s)',[site,org,'Local sintético'])
  c.execute('insert into cameras(id,organization_id,site_id,name) values(%s,%s,%s,%s)',[cam,org,site,'Entrada sintética'])
  c.execute("insert into camera_profiles(id,organization_id,camera_id,version,environment_description,monitoring_goals) values(%s,%s,%s,1,'Synthetic','[]')",[profile,org,cam])
  zone=uid(i*100+90)
  c.execute("insert into camera_zones(id,organization_id,camera_profile_id,name,zone_type,polygon) values(%s,%s,%s,'Perímetro QA','restricted','[]')",[zone,org,profile])
  events=[]
  for n,text,kind in [(10,'Entrega de pacote na porta','delivery'),(11,'Pessoa tocou instrumento musical violão','object_present'),(12,'Piano no balcão','object_present'),(13,'Caixa foi retirada do balcão','object_removed')]:
   event=uid(i*100+n);events.append(event)
   c.execute("""insert into events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,started_at,ended_at,expires_at,analyzed_payload,confidence)
    values(%s,%s,%s,%s,%s,1,%s,%s,'2026-10-10T14:00Z','2026-10-10T14:00Z','2099-01-01',%s,.9)""",[event,org,cam,site,profile,text,kind,json.dumps({'headline':text})])
  for n,text,age,confidence in [(14,'Provável criança perto do piano','child',.8),(15,'Pessoa perto do piano','child',.3),(16,'Adulto perto do piano','adult',.9),(17,'Texto menciona criança na área',None,0),(18,'Provável criança na porta','child',.8)]:
   event=uid(i*100+n);events.append(event)
   payload={'headline':text,'people':[{'apparentAgeGroup':age,'apparentAgeGroupConfidence':confidence}] if age else []}
   c.execute("""insert into events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,started_at,ended_at,expires_at,analyzed_payload,confidence)
    values(%s,%s,%s,%s,%s,1,%s,'person_entered','2026-10-10T14:00Z','2026-10-10T14:00Z','2099-01-01',%s,.9)""",[event,org,cam,site,profile,text,json.dumps(payload)])
  assets={}
  for n,kind in [(20,'ready'),(21,'expired')]:
   asset=uid(i*100+n);assets[kind]=asset;path=org+'/synthetic-'+kind+'.png'
   c.execute("insert into storage_assets(id,organization_id,camera_id,event_id,kind,status,bucket,storage_path,mime_type,captured_at,expires_at) values(%s,%s,%s,%s,'event_keyframe','ready','event-keyframes',%s,'image/png',now(),%s)",[asset,org,cam,events[0],path,'2000-01-01' if kind=='expired' else '2099-01-01'])
  c.execute("update events set zone_ids=array[%s::uuid],after_confirmed_closing=true where id=any(%s::uuid[])",[zone,[events[2],events[4]]])
  fixture[label]=dict(org=org,site=site,cam=cam,profile=profile,zone=zone,events=events,assets=assets)
 # Standard canonical commercial eligibility is explicit, no feature flags.
 c.execute("insert into camera_plan_catalog(code,display_name,long_term_keyframes,temporary_frame_days,maximum_analysis_frames) values('basic','Synthetic',1,1,1),('intensive','Synthetic VIP',1,1,1) on conflict do nothing")
 price=uid(900);c.execute("insert into camera_plan_price_versions(id,plan_code,amount_cents) values(%s,'basic',100)",[price])
 c.execute("insert into camera_subscriptions(camera_id,organization_id,plan_code,price_version_id,status,current_period_start,current_period_end) values(%s,%s,'basic',%s,'active',now()-interval '1 day',now()+interval '1 day')",[fixture['standard']['cam'],fixture['standard']['org'],price])
 c.execute("insert into vip_plan_catalog(code,display_name,included_cameras,monthly_amount_cents,annual_amount_cents,excess_camera_monthly_cents) values('vip10','Synthetic VIP',10,100,1000,10)")
 op,proj,prop,contract=map(uid,[901,902,903,904]);org=fixture['vip']['org']
 c.execute("insert into sales_operators(id,name,email) values(%s,'Synthetic Operator','synthetic@example.invalid')",[op])
 c.execute("insert into vip_projects(id,sales_operator_id,name,company_name,lead_name,lead_email,selected_plan_code,expected_camera_count,organization_id,status) values(%s,%s,'Synthetic','Synthetic','Synthetic','lead@example.invalid','vip10',10,%s,'active')",[proj,op,org])
 c.execute("insert into vip_proposals(id,project_id,version,plan_code,camera_count,recommended_monthly_plan_code,recommended_annual_plan_code,pricing_snapshot,proof_snapshot) values(%s,%s,1,'vip10',10,'vip10','vip10','{}','{}')",[prop,proj])
 c.execute("insert into vip_contracts(id,project_id,proposal_id,organization_id,plan_code,billing_cycle,included_cameras,contracted_camera_count,excess_camera_count,base_amount_cents,excess_camera_monthly_cents,initial_invoice_total_cents,estimated_first_year_total_cents,status,base_period_start,base_period_end) values(%s,%s,%s,%s,'vip10','monthly',10,10,0,100,10,100,1200,'active',now()-interval '1 day',now()+interval '1 day')",[contract,proj,prop,org])
 c.execute("insert into vip_project_sites(project_id,organization_id,site_id) values(%s,%s,%s)",[proj,org,fixture['vip']['site']])
 c.execute("insert into vip_project_cameras(project_id,organization_id,camera_id,site_id,linked_by) values(%s,%s,%s,%s,%s)",[proj,org,fixture['vip']['cam'],fixture['vip']['site'],users['vip']['id']])
 c.execute("update cameras set analysis_plan_code='intensive' where id=%s",[fixture['vip']['cam']])
 for f in fixture.values():
  c.execute("insert into assistant_allowances(organization_id,source,period_start,period_end,included_interactions,expires_at) values(%s,'manual',now()-interval '1 day',now()+interval '1 day',100,now()+interval '1 day')",[f['org']])
 assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==153
 assert c.execute("select to_regclass('private.assistant_embedding_control_v3') is null").fetchone()[0]
 assert c.execute('select count(*) from event_embeddings').fetchone()[0]==0
 c.execute("notify pgrst,'reload schema'")
(out/'fixtures.json').write_text(json.dumps(fixture))
print('Synthetic retained evidence and canonical active Standard/VIP fixtures ready; feature controls OFF; embeddings empty.')
