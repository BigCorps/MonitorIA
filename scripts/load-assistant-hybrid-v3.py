"""Bounded OFFLINE load/cancellation suite. Called only with the disposable socket.
No DSN/HTTP/API/customer data. 4009 vectors, 32 queries per concurrency step.
"""
import concurrent.futures, json, math, threading, time
import psycopg

def run(native, socket, database, c):
    native.identity(c,'postgres')
    c.execute('''insert into public.events(id,organization_id,camera_id,site_id,profile_id,profile_version,
      summary,primary_event_type,started_at,ended_at,expires_at,confidence,analyzed_payload)
      select ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,%s,%s,%s,%s,1,
      'Registro neutro','scene_change','2026-10-09T14:00:00Z','2026-10-09T14:00:00Z','2099-01-01',.9,'{}'
      from generate_series(1,4000)i''',[native.ORG,native.CAM,native.SITE,native.uid(940)])
    noise=json.dumps([math.sin(i+1) for i in range(768)])
    c.execute('''insert into public.event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,expires_at)
      select id,organization_id,'text-embedding-3-small',768,%s,assistant_embedding_hash,2,expires_at
      from public.events where id::text like '20000000-%%' ''',[noise])
    c.execute('analyze')
    results=[]
    def query(i):
        with native.connect(socket,database) as client:
            client.execute("set statement_timeout='2000ms'");client.execute("set lock_timeout='500ms'")
            native.identity(client)
            start=time.perf_counter()
            try:
                first=native.search(client,{'p_camera_id':native.CAM} if i%2 else {})
                second=native.search(client,{'p_embedding':native.vector(),**({'p_camera_id':native.CAM} if i%2 else {})})
                assert first['total'] is None and second['total'] is None
                assert all(e['id']!=native.uid(7) for e in first['events']+second['events'])
                return (time.perf_counter()-start)*1000,None
            except psycopg.Error as error:return (time.perf_counter()-start)*1000,error.sqlstate
    for concurrency in [1,2,4,8]:
        start=time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
            outcomes=list(pool.map(query,range(32)))
        elapsed=time.perf_counter()-start;times=[x[0] for x in outcomes]
        results.append({'concurrency':concurrency,'pairs':32,'p50Ms':native.percentile(times,.5),
          'p95Ms':native.percentile(times,.95),'p99Ms':native.percentile(times,.99),
          'pairsPerSecond':32/elapsed,'errors':[error for _,error in outcomes if error]})
    # An external deadline must cancel the real RPC while its table lock is held.
    with native.connect(socket,database) as locker, native.connect(socket,database) as reader:
        native.identity(locker,'postgres');locker.execute('begin');locker.execute('lock public.events in access exclusive mode')
        native.identity(reader);reader.execute("set statement_timeout='40ms'")
        start=time.perf_counter()
        try:native.search(reader)
        except psycopg.errors.QueryCanceled:timeout_ms=(time.perf_counter()-start)*1000
        else:raise AssertionError('external statement timeout failed')
        locker.execute('rollback');reader.execute("set statement_timeout='2000ms'");assert native.search(reader)['returnedCount']>0
    # Explicit client cancellation on an in-flight real RPC, not pg_sleep.
    with native.connect(socket,database) as locker, native.connect(socket,database) as reader:
        native.identity(locker,'postgres');locker.execute('begin');locker.execute('lock public.events in access exclusive mode')
        native.identity(reader);ready=threading.Event()
        def blocked():
            ready.set()
            try:native.search(reader)
            except psycopg.errors.QueryCanceled:return '57014'
            raise AssertionError('client cancellation failed')
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(blocked);ready.wait(1)
            for _ in range(100):
                state=locker.execute("select wait_event_type from pg_stat_activity where pid=%s",[reader.info.backend_pid]).fetchone()
                if state and state[0]=='Lock':break
                time.sleep(.01)
            else:raise AssertionError('RPC did not enter lock wait')
            reader.cancel_safe(timeout=1);assert future.result(timeout=2)=='57014'
        locker.execute('rollback');assert native.search(reader)['returnedCount']>0
    native.identity(c,'postgres');c.execute("delete from public.events where id::text like '20000000-%%'");c.execute('analyze')
    return {'syntheticOnly':True,'vectors':4009,'dimensions':768,'externalRpcTimeoutMs':2000,
      'load':results,'lockWaitCancelledMs':timeout_ms,'explicitCancel':'57014; connection reusable',
      'limits':'32 samples per step / one local machine / not production capacity or provider latency'}
