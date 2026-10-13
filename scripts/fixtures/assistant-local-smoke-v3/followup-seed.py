"""Only the owned loopback synthetic database; never accepts credentials/remote DSN."""
import json
from pathlib import Path
import psycopg
root=Path(__file__).resolve().parents[3];out=root/'work/real-smoke'
fixtures=json.loads((out/'fixtures.json').read_text())
with psycopg.connect(host=str(out/'socket'),dbname='postgres',user='postgres') as connection:
 for index,label in enumerate(['standard','vip']):
  f=fixtures[label];events=[]
  for number,minutes in enumerate([10,20,90]):
   event=f'20000000-0000-4000-8000-{8000+index*10+number:012d}';events.append(event)
   text='Acontecimento sintético recente' if minutes<30 else 'Acontecimento sintético fora do recorte'
   connection.execute("""insert into events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,started_at,ended_at,expires_at,analyzed_payload,confidence)
     values(%s,%s,%s,%s,%s,1,%s,'person_present',now()-(%s*interval '1 minute'),now()-(%s*interval '1 minute'),now()+interval '1 day',%s,.9)""",
     [event,f['org'],f['cam'],f['site'],f['profile'],text,minutes,minutes,json.dumps({'headline':text,'summary':text})])
  f['followupEvents']=events
(out/'fixtures.json').write_text(json.dumps(fixtures))
print('Synthetic minute-window events seeded in the owned isolated database only.')
