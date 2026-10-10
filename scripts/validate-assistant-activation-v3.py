"""Additional activation invariants, synthetic local DB only."""
import concurrent.futures, time
import psycopg
from psycopg import sql

def run(native, c, socket, database):
    tables=['events','event_embeddings','cameras','sites']
    contexts=[('authenticated',native.USER,'aal2',None),('authenticated',native.USER,'aal1',None),
      ('authenticated',native.OTHER_USER,'aal2',None),('authenticated',native.USER,'aal2','not-granted')]
    def visible():
        rows=[]
        for role,user,aal,client in contexts:
            native.identity(c,role,user,aal,client)
            rows.append([c.execute(sql.SQL('select count(*) from public.{}').format(sql.Identifier(table))).fetchone()[0] for table in tables])
        native.identity(c,'postgres');return rows
    actual=visible()
    with c.transaction(force_rollback=True):
        for table in tables:
            c.execute(sql.SQL('alter policy {} on public.{} using (private.is_org_member(organization_id))').format(sql.Identifier(table+'_select_member'),sql.Identifier(table)))
        expected=visible()
    assert actual==expected,'optimized membership policies changed visibility'
    native.identity(c,'postgres')
    # Membership helper contains no organization supplied by caller; definer
    # scope/ACL stay private and only current UID's grants are returned.
    native.identity(c)
    assert list(map(str,c.execute('select private.assistant_accessible_orgs_v3()').fetchone()[0]))==[native.ORG]
    native.identity(c,'postgres')
    c.execute('update private.assistant_embedding_control_v3 set enabled=true')
    c.execute("update public.events set summary='Pessoa com mochila retirada' where id=%s",[native.uid(1)])
    with native.connect(socket,database) as worker:
        native.identity(worker,'service_role')
        jobs=worker.execute('select public.assistant_claim_embedding_jobs_v3(16)').fetchone()[0]
        job=next(j for j in jobs if j['eventId']==native.uid(1))
        with native.connect(socket,database) as holder:
            native.identity(holder,'postgres');holder.execute('begin')
            holder.execute('select id from public.events where id=%s for update',[native.uid(1)])
            def finish():
                return worker.execute('select public.assistant_finish_embedding_job_v3(%s,%s,%s,%s)',
                  [job['eventId'],job['leaseToken'],job['sourceHash'],native.vector()]).fetchone()[0]
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                future=pool.submit(finish)
                for _ in range(100):
                    state=c.execute('select wait_event_type from pg_stat_activity where pid=%s',[worker.info.backend_pid]).fetchone()
                    if state and state[0]=='Lock':break
                    time.sleep(.01)
                else:raise AssertionError('finish did not wait on source')
                c.execute('update private.assistant_embedding_control_v3 set enabled=false')
                holder.execute('rollback');assert future.result(timeout=3) is False
    assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[native.uid(1)]).fetchone()[0]==0
    # Restore fixtures so the existing nine-group lifecycle suite stays unchanged.
    c.execute('delete from private.assistant_embedding_jobs_v3')
    c.execute('update public.events set summary=%s where id=%s',['Entrega de pacote na porta',native.uid(1)])
    native.store(c,native.uid(1),native.vector())
    # Disposable fixture reset only; production reservations are never refunded.
    c.execute('update private.assistant_embedding_control_v3 set reserved_tokens=0')
    return ['optimized/canonical SELECT policies identical for four JWT/MFA/tenant contexts',
      'private membership helper restricted to current UID',
      'finish blocked on source then control disabled: no vector published; fixture restored']
