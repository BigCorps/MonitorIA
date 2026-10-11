"""Only disposable native fixture, synthetic scenes, force rollback. Never opens a remote DSN."""
import json, re, unicodedata
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]

def projection(text,kind):
    body=unicodedata.normalize('NFKD',text).encode('ascii','ignore').decode().lower()
    body=re.sub('[^a-z0-9]+',' ',body)
    if re.search(r'\b(nao|sem|exceto|menos|not|nenhuma?|ninguem|nunca|nem|ausencia)\b',body):return 'acontecimento atividade'
    source=body+' '+kind.replace('_',' ')
    catalog=json.loads((ROOT/'src/assistant/embedding-concepts-v3.json').read_text())
    words=sorted(word for word,pattern in catalog if re.search(r'(^| )('+pattern+r')( |$)',source))
    return 'acontecimento '+(' '.join(words) or 'atividade')

def run(native,c):
    fixture=json.loads((ROOT/'test/fixtures/assistant-semantic-relevance-v2.json').read_text())
    native.identity(c,'postgres')
    with c.transaction(force_rollback=True):
        ids={}
        for i,scene in enumerate(fixture['scenes']):
            ident=native.uid(3000+i);ids[scene['id']]=ident
            payload={'headline':scene['text'],'people':[{'apparentAgeGroup':scene['age'],'apparentAgeGroupConfidence':scene.get('ageConfidence',0)}] if scene.get('age') else []}
            c.execute('''insert into public.events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,
              started_at,ended_at,expires_at,confidence,analyzed_payload) values(%s,%s,%s,%s,%s,1,%s,%s,'2026-10-09T14:00Z','2026-10-09T14:00Z','2099-01-01',.9,%s)''',
              [ident,native.ORG,native.CAM,native.SITE,native.uid(940),scene['text'],scene['type'],json.dumps(payload)])
            for vehicle in scene.get('vehicleTypes',[]):c.execute('insert into public.event_vehicles(event_id,organization_id,vehicle_type,confidence) values(%s,%s,%s,.9)',[ident,native.ORG,vehicle])
            actual=c.execute('select assistant_embedding_text from public.events where id=%s',[ident]).fetchone()[0]
            assert actual==projection(scene['text'],scene['type']),(scene['id'],actual)
            native.store(c,ident,native.vector())
        native.identity(c)
        def semantic(query,concepts,age=None):
            result=native.search(c,{'p_query':query,'p_embedding':native.vector(),'p_semantic_query':query if concepts is not None else None,'p_apparent_age_group':age})
            return {e['id'] for e in result['events'] if e['matchType']!='lexical' and e['id'] in ids.values()}
        assert semantic('moto na entrada',['moto','entrada'])=={ids['motorbike']}
        assert semantic('objeto retirado',['objeto','retirada'])=={ids['removal'],ids['box-removed']}
        assert ids['box-removed'] not in semantic('caixa no balcão',['pacote','balcao'])
        assert ids['box-removed'] in semantic('caixa retirada do balcão',['pacote','retirada','balcao'])
        assert ids['car'] not in semantic('carro na entrada',['carro','entrada'])
        assert ids['car'] in semantic('carro entrou',['carro','entrada'])
        assert semantic('caminhão',['caminhao'])==set()
        assert semantic('criança',['pessoa'],'child')=={ids['child']}
        assert semantic('criança',['pessoa'])==set()
        assert semantic('nenhuma moto',['moto'])==set()
        assert semantic('"moto"',['moto'])==set()
        assert semantic('moto',None)==set()
        assert semantic('carro e moto',['carro','moto'])==set()
        native.identity(c,'postgres')
    native.identity(c,'postgres')
    return {'syntheticScenes':len(fixture['scenes']),'checks':['v2 source projection parity with accents/types and negative scenes',
      'perfect-vector vehicle subtype and canonical removal guards','missing/low-confidence/textual child remains excluded',
      'direct RPC negation/exact/missing compatibility cannot broaden semantics','multiple vehicle constraints require every subtype','removed-from location never becomes present-at location; entered action is not entrance location'],
      'scope':'synthetic identical vectors test guards, NOT measured model precision/recall'}
