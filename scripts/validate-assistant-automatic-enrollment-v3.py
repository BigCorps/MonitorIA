"""Native synthetic-only onboarding checks; no remote connection/provider calls."""
import psycopg

def run(native,c):
    checks=[]
    with c.transaction(force_rollback=True):
        native.identity(c,'postgres')
        c.execute('update private.assistant_embedding_control_v3 set enabled=true,automatic_enrollment=true,organization_ids=\'{}\',backfill_enabled=false')
        c.execute('insert into public.billing_accounts(organization_id,entitlement_enforcement_enabled) values(%s,true) on conflict(organization_id) do update set entitlement_enforcement_enabled=true',[native.OTHER_ORG])
        enabled=lambda org: c.execute('select private.assistant_embedding_org_enabled_v3(%s)',[org]).fetchone()[0]
        assert not enabled(native.OTHER_ORG)
        assert not enabled(native.uid(9999))
        assert enabled(native.ORG) # Explicit legacy fixture entitlement.
        checks.append('automatic mode needs no UUID list; nonexistent/unentitled denied; canonical legacy allowed')
        trial=native.uid(960)
        c.execute("insert into public.trial_runs(id,organization_id,status,capture_started_at,capture_ends_at,exploration_ends_at,purge_after) values(%s,%s,'exploration',now(),now()+interval '1 hour',now()+interval '2 days',now()+interval '3 days')",[trial,native.OTHER_ORG])
        assert enabled(native.OTHER_ORG)
        event=native.uid(970)
        c.execute("""insert into public.events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,started_at,ended_at,expires_at,analyzed_payload,confidence)
          select %s,organization_id,camera_id,site_id,profile_id,profile_version,'Synthetic package','delivery',now(),now(),now()+interval '1 day','{}',confidence from public.events where id=%s""",[event,native.uid(7)])
        jobs=c.execute('select public.assistant_claim_embedding_jobs_v3(16)').fetchone()[0]
        job=next(j for j in jobs if j['eventId']==event)
        c.execute("update public.trial_runs set status='expired' where id=%s",[trial])
        assert not c.execute('select public.assistant_finish_embedding_job_v3(%s,%s,%s,%s)',[event,job['leaseToken'],job['sourceHash'],native.vector()]).fetchone()[0]
        assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[event]).fetchone()[0]==0
        checks.append('new eligible tenant auto-enqueues; expiry between claim/finish prevents vector publication')
        for status,allowed in [('draft',False),('ready',False),('running',True),('capture_completed',True),('exploration',True),('expired',False),('purged',False)]:
            c.execute('update public.trial_runs set status=%s where id=%s',[status,trial]);assert enabled(native.OTHER_ORG)==allowed,status
        c.execute("update public.trial_runs set status='exploration',capture_started_at=now()-interval '3 days',capture_ends_at=now()-interval '2 days',exploration_ends_at=now()-interval '1 day' where id=%s",[trial])
        assert not enabled(native.OTHER_ORG)
        checks.append('canonical trial onboarding/capture/exploration/expiration/purge transitions')
        c.execute("insert into public.assistant_allowances(organization_id,source,period_start,period_end,included_interactions,expires_at) values(%s,'manual',now()-interval '1 hour',now()+interval '1 hour',10,now()+interval '1 hour')",[native.OTHER_ORG])
        assert enabled(native.OTHER_ORG)
        c.execute("update public.assistant_allowances set period_start=now()-interval '3 hours',period_end=now()-interval '2 hours',expires_at=now()-interval '1 hour' where organization_id=%s and source='manual'",[native.OTHER_ORG])
        assert not enabled(native.OTHER_ORG)
        checks.append('manual allowance expiration re-evaluated; quota not used as entitlement substitute')
        c.execute("insert into public.camera_plan_catalog(code,display_name,long_term_keyframes,temporary_frame_days,maximum_analysis_frames) values('basic','Synthetic',1,1,1) on conflict do nothing")
        price=native.uid(980)
        c.execute("insert into public.camera_plan_price_versions(id,plan_code,amount_cents) values(%s,'basic',100)",[price])
        c.execute("insert into public.camera_subscriptions(camera_id,organization_id,plan_code,price_version_id,status,current_period_start,current_period_end,grace_ends_at) values(%s,%s,'basic',%s,'active',now()-interval '1 day',now()+interval '1 day',now()+interval '2 days')",[native.uid(912),native.OTHER_ORG,price])
        for status,allowed in [('active',True),('change_scheduled',True),('cancel_at_period_end',True),('grace_period',True),('cancelled',False),('suspended',False),('pending_payment',False)]:
            c.execute('update public.camera_subscriptions set status=%s where camera_id=%s',[status,native.uid(912)]);assert enabled(native.OTHER_ORG)==allowed,status
        c.execute("update public.camera_subscriptions set status='cancel_at_period_end',current_period_start=now()-interval '2 days',current_period_end=now()-interval '1 day' where camera_id=%s",[native.uid(912)])
        assert not enabled(native.OTHER_ORG)
        c.execute("update public.camera_subscriptions set status='grace_period',grace_ends_at=now()-interval '1 hour' where camera_id=%s",[native.uid(912)])
        assert not enabled(native.OTHER_ORG)
        checks.append('Standard activation/cancel-at-period-end/grace/suspension/payment/expiry canonical transitions')
        c.execute("insert into public.camera_plan_catalog(code,display_name,long_term_keyframes,temporary_frame_days,maximum_analysis_frames) values('intensive','Synthetic VIP',1,1,1) on conflict do nothing")
        c.execute("insert into public.vip_plan_catalog(code,display_name,included_cameras,monthly_amount_cents,annual_amount_cents,excess_camera_monthly_cents) values('vip10','Synthetic VIP',10,100,1000,10)")
        operator,project,proposal,contract=[native.uid(i) for i in [981,982,983,984]]
        c.execute("insert into public.sales_operators(id,name,email) values(%s,'Synthetic Operator','synthetic@example.invalid')",[operator])
        c.execute("insert into public.vip_projects(id,sales_operator_id,name,company_name,lead_name,lead_email,selected_plan_code,expected_camera_count,organization_id,status) values(%s,%s,'Synthetic Project','Synthetic Company','Synthetic Lead','lead@example.invalid','vip10',10,%s,'active')",[project,operator,native.OTHER_ORG])
        c.execute("insert into public.vip_proposals(id,project_id,version,plan_code,camera_count,recommended_monthly_plan_code,recommended_annual_plan_code,pricing_snapshot,proof_snapshot) values(%s,%s,1,'vip10',10,'vip10','vip10','{}','{}')",[proposal,project])
        c.execute("insert into public.vip_contracts(id,project_id,proposal_id,organization_id,plan_code,billing_cycle,included_cameras,contracted_camera_count,excess_camera_count,base_amount_cents,excess_camera_monthly_cents,initial_invoice_total_cents,estimated_first_year_total_cents,status,base_period_start,base_period_end) values(%s,%s,%s,%s,'vip10','monthly',10,10,0,100,10,100,1200,'active',now()-interval '1 day',now()+interval '1 day')",[contract,project,proposal,native.OTHER_ORG])
        assert enabled(native.OTHER_ORG)
        for status,allowed in [('grace_period',True),('suspended',False),('cancelled',False),('active',True)]:
            c.execute('update public.vip_contracts set status=%s where id=%s',[status,contract]);assert enabled(native.OTHER_ORG)==allowed,status
        c.execute("update public.vip_projects set status='cancelled' where id=%s",[project]);assert not enabled(native.OTHER_ORG)
        checks.append('VIP active/grace/suspended/cancelled contract and project use canonical eligibility')
        c.execute('insert into private.assistant_search_preferences_v3(organization_id,enabled) values(%s,false)',[native.ORG])
        assert not enabled(native.ORG)
        c.execute('update private.assistant_search_preferences_v3 set enabled=true where organization_id=%s',[native.ORG])
        assert enabled(native.ORG)
        for role,user,aal,org in [('authenticated',native.USER,'aal2',native.ORG),('authenticated',native.USER,'aal1',native.ORG),('authenticated',native.OTHER_USER,'aal2',native.ORG),('anon',native.USER,'aal2',native.ORG)]:
            native.identity(c,role,user,aal)
            if role=='authenticated' and user==native.USER and aal=='aal2':
                assert c.execute('select public.assistant_hybrid_rollout_v3(%s)',[org]).fetchone()[0]
            else:
                try:
                    with c.transaction():c.execute('select public.assistant_hybrid_rollout_v3(%s)',[org])
                except psycopg.errors.InsufficientPrivilege:pass
                else:raise AssertionError('unauthorized rollout lookup')
        native.identity(c,'postgres')
        c.execute('update private.assistant_embedding_control_v3 set enabled=false')
        assert not enabled(native.ORG)
        checks.append('opt-out, OFF kill switch, member/MFA/tenant guards and anon deny')
    native.identity(c,'postgres')
    return checks
