"""Actual local broker/Storage retention checks; synthetic fixtures only, no remote DSN."""
import base64,json,time,urllib.request,urllib.error
from pathlib import Path
import psycopg
ROOT=Path(__file__).resolve().parents[3];OUT=ROOT/'work/real-smoke'
keys=json.loads((OUT/'keys.json').read_text());users=json.loads((OUT/'auth-fixtures.json').read_text());fixtures=json.loads((OUT/'fixtures.json').read_text());checks=[]
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args):return None
opener=urllib.request.build_opener(NoRedirect)
def request(url,headers={}):
 try:r=opener.open(urllib.request.Request(url,headers=headers),timeout=10)
 except urllib.error.HTTPError as e:r=e
 with r:return r.status,dict(r.headers),r.read()
def verify(name,ok):
 checks.append({'name':name,'passed':ok})
 if not ok:raise RuntimeError('local_retention_check_failed:'+name)
with psycopg.connect(host=str(OUT/'socket'),dbname='postgres',user='postgres',autocommit=True) as c:
 for label,port in [('standard',3000),('vip',3001)]:
  f=fixtures[label];asset=f['assets']['ready'];event=f['events'][0]
  broker=lambda:request(f'http://127.0.0.1:{port}/api/storage-assets/{asset}',{'Cookie':users[label]['aal2Cookie']})
  direct=lambda:request('http://127.0.0.1:54321/storage/v1/object/authenticated/event-keyframes/'+f['org']+'/synthetic-ready.png',{'apikey':keys['anon'],'Authorization':'Bearer '+users[label]['aal2Token']})
  try:
   for kind,sql in [('event_expired',"update events set expires_at='2000-01-01' where id=%s"),('event_deleted','update events set deleted_at=now() where id=%s'),('asset_deleted','update storage_assets set deleted_at=now() where id=%s')]:
    c.execute(sql,[asset if kind=='asset_deleted' else event]);verify(label+'_'+kind+'_broker_denied',broker()[0]==404);verify(label+'_'+kind+'_direct_denied',direct()[0] in [400,401,403,404])
    c.execute("update events set expires_at='2099-01-01',deleted_at=null where id=%s",[event]);c.execute('update storage_assets set deleted_at=null where id=%s',[asset])
   c.execute('update storage_assets set event_id=null where id=%s',[asset]);verify(label+'_optional_event_broker',broker()[0]==307);verify(label+'_optional_event_direct',direct()[0]==200)
   c.execute('update storage_assets set event_id=%s where id=%s',[event,asset])
   c.execute('update storage_assets set expires_at=null where id=%s',[asset]);verify(label+'_null_asset_retention_broker',broker()[0]==307);verify(label+'_null_asset_retention_direct',direct()[0]==200)
   c.execute("update storage_assets set expires_at='2099-01-01' where id=%s",[asset]);c.execute("update events set expires_at=now()+interval '8 seconds' where id=%s",[event])
   status,headers,_=broker();signed=next(v for k,v in headers.items() if k.lower()=='location') if status==307 else ''
   from urllib.parse import urlparse,parse_qs
   token=parse_qs(urlparse(signed).query).get('token',[''])[0];claims=json.loads(base64.urlsafe_b64decode(token.split('.')[1]+'==')) if token else {}
   verify(label+'_event_bounded_signed_ttl',status==307 and 0<claims.get('exp',0)-claims.get('iat',0)<=8)
   verify(label+'_signed_png_before_expiry',request(signed)[0]==200)
   while time.time()<=claims['exp']+1:time.sleep(.2)
   verify(label+'_signed_png_after_expiry_denied',request(signed)[0] in [400,401,403,404]);verify(label+'_expired_event_broker_after_ttl',broker()[0]==404)
  finally:
   c.execute("update events set expires_at='2099-01-01',deleted_at=null where id=%s",[event]);c.execute("update storage_assets set expires_at='2099-01-01',deleted_at=null,event_id=%s where id=%s",[event,asset])
(OUT/'retention-report.json').write_text(json.dumps({'syntheticOnly':True,'realStorage':True,'checks':checks},indent=2)+'\n')
print('Actual broker/Storage retention '+str(len(checks))+' checks passed; no bearer URL recorded.')
