"""Real PostgREST HTTP/JWT -> native RLS integration, offline Unix sockets only.
Auth issuance/refresh and Storage signing services are not emulated as validated.
"""
import base64, hashlib, hmac, http.client, json, os, secrets, socket, time
from pathlib import Path
IMAGE='postgrest/postgrest@sha256:0a46780309a604cdc8b56c776c6e5e15788ce58174d709e40459ab5a2d44d228'

def run(native, pg_socket, database, c, out):
    rest_dir=out/'rest-socket';rest_dir.mkdir(exist_ok=True);rest_dir.chmod(0o777)
    rest_socket=rest_dir/'pgrst.sock';name=f'monitoria-v3-http-{os.getpid()}'
    jwt_secret=secrets.token_bytes(32).hex()  # Ephemeral local-only; never printed/saved.
    def token(user,aal='aal2',expire=None):
        b64=lambda b:base64.urlsafe_b64encode(b).rstrip(b'=')
        header=b64(json.dumps({'alg':'HS256','typ':'JWT'}).encode())
        body=b64(json.dumps({'sub':user,'role':'authenticated','aal':aal,'exp':expire or int(time.time())+300}).encode())
        unsigned=header+b'.'+body
        return (unsigned+b'.'+b64(hmac.new(jwt_secret.encode(),unsigned,hashlib.sha256).digest())).decode()
    def request(path,body=None,authorization=None):
        conn=http.client.HTTPConnection('localhost',timeout=3)
        def connect():
            conn.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);conn.sock.settimeout(3);conn.sock.connect(str(rest_socket))
        conn.connect=connect
        headers={'Content-Type':'application/json'}
        if authorization:headers['Authorization']='Bearer '+authorization
        conn.request('POST' if body is not None else 'GET',path,json.dumps(body) if body is not None else None,headers)
        response=conn.getresponse();data=json.loads(response.read() or b'null');status=response.status;conn.close()
        return status,data
    try:
        native.docker('run','-d','--name',name,'--network','none',
          '--mount',f'type=bind,src={pg_socket},dst=/var/run/postgresql,readonly',
          '--mount',f'type=bind,src={rest_dir},dst=/var/run/postgrest',
          '-e',f'PGRST_DB_URI=postgresql://authenticator@/{database}?host=/var/run/postgresql',
          '-e','PGRST_DB_SCHEMAS=public','-e','PGRST_DB_ANON_ROLE=anon',
          '-e','PGRST_SERVER_UNIX_SOCKET=/var/run/postgrest/pgrst.sock',
          '-e',f'PGRST_JWT_SECRET={jwt_secret}',IMAGE)
        for _ in range(100):
            try:
                if request('/')[0]==200:break
            except (OSError,http.client.HTTPException):pass
            time.sleep(.1)
        else:raise RuntimeError('isolated PostgREST unavailable')
        body={'p_organization_id':native.ORG,'p_from':'2026-10-09','p_to':'2026-10-10','p_query':'entrega'}
        path='/rpc/assistant_hybrid_event_search_v3';checks=[]
        for label,auth in [('anon',None),('aal1',token(native.USER,'aal1')),('outsider',token(native.OTHER_USER)),
          ('expired',token(native.USER,expire=int(time.time())-60)),('bad-signature',token(native.USER)[:-4]+'AAAA')]:
            status,data=request(path,body,auth);assert status>=400,(label,status);checks.append(label+' denied')
        good=token(native.USER)
        status,data=request(path,body,good);assert status==200 and data['returnedCount']>0
        assert all(e['id'] not in [native.uid(7),native.uid(8),native.uid(9)] for e in data['events'])
        status,data=request(path,{**body,'p_organization_id':native.OTHER_ORG},good);assert status==403
        checks.append('valid AAL2 RPC; tenant spoof denied; expired/deleted evidence excluded')
        status,data=request('/events?select=id&id=in.('+','.join([native.uid(1),native.uid(7)])+')',authorization=good)
        assert status==200 and [e['id'] for e in data]==[native.uid(1)]
        status,data=request('/event_embeddings?select=event_id&organization_id=eq.'+native.OTHER_ORG,authorization=good)
        assert status==200 and data==[];checks.append('direct event/embedding reads retain RLS')
        status,data=request('/rpc/assistant_search_access_v3',{'p_organization_id':native.ORG},good)
        assert status==200 and data is True
        # Real server role/schema/argument resolution for exact registered counts.
        status,data=request('/rpc/assistant_people_appearances_v3',{k:v for k,v in body.items() if k!='p_query'},good)
        assert status==200 and data['totalAppearances']==6 and data['totalEvents']==6
        checks.append('exact six structured appearances over HTTP; semantic top-k not counted')
        native.identity(c,'postgres')
        c.execute('delete from public.organization_members where organization_id=%s and user_id=%s',[native.ORG,native.USER])
        status,data=request(path,body,good);assert status==403;checks.append('membership revocation denies still-valid JWT')
        # Restore synthetic fixture; auth hooks are irrelevant to this test.
        c.execute("insert into public.organization_members(organization_id,user_id,role) values(%s,%s,'owner')",[native.ORG,native.USER])
        return {'postgrestImage':IMAGE,'network':'none; HTTP over Unix socket; no paid project',
          'checks':checks,'limitations':['JWT signed locally; actual Auth issuance/cookie renewal/MFA enrollment not exercised',
            'Storage signing service and Next SSR browser flow require approved environment verification']}
    finally:native.docker('rm','-f','-v',name)
