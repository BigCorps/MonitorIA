#!/usr/bin/env python3
"""PDV cross-zone migration chain on an isolated, production-faithful Supabase PG 17.6.1.147 clone.

network=none, synthetic data only, never touches a hosted project. The clone is built by replaying the
repository history (which does NOT replay cleanly: production drifted, see scripts/pdv/clone/README.md),
then applying scripts/pdv/clone/parity-patch.sql, then asserting that the catalog fingerprint of every
table the chain touches equals the read-only fingerprint captured from production on 2026-10-31.

Usage: python3 scripts/test-pdv-cross-zone-chain-faithful.py
Env:   PDV_CLONE_IMAGE (default mirror.gcr.io/supabase/postgres:17.6.1.147)
"""
import concurrent.futures, hashlib, json, os, pathlib, re, secrets, subprocess, threading, time, unittest, uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
MIG = ROOT / 'supabase/migrations'
CLONE = ROOT / 'scripts/pdv/clone'
IMAGE = os.environ.get('PDV_CLONE_IMAGE', 'mirror.gcr.io/supabase/postgres:17.6.1.147')
DOCKER = ['docker']
CHAIN = ['20261027190220_pdv_visual_queue_off', '20261027194524_pdv_visual_retry_off',
         '20261028010751_pdv_visual_storage_off', '20261028013121_pdv_visual_calibration_off',
         # 20261028134816_pdv_temporal_sessions_off: already in production as 20261030182204. NOT reapplied.
         '20261028190243_pdv_temporal_reconciliation_off', '20261031015437_pdv_cross_zone_atomic_context_off']
CHAIN_SHA = {'20261031015437_pdv_cross_zone_atomic_context_off': 'ec724ab63cc2ec6e65b44fe2162ca555828c0b6ec44c49d5b336705a67d96673'}
# Tables written, read or locked by the chain. Every catalog category must match production exactly.
CLOSURE = ['cameras', 'camera_profiles', 'camera_zones', 'operational_sessions', 'organizations', 'sites',
           'storage_assets', 'pdv_legal_camera_bindings', 'pdv_legal_sale_items', 'pdv_legal_sale_records',
           'pdv_temporal_gates', 'pdv_temporal_sessions', 'pdv_temporal_upload_reservations']
ORG, ORG_B, CAM, CAM_B, PROFILE = (f'00000000-0000-4000-8000-{n:012}' for n in (1, 99, 2, 902, 4))
LIFE_ZONE, IDEAL_ZONE = '00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000006'
LIFE, IDEAL, BRANCH = '8CFE728B0857', 'FC77706E2048', '37766'
USER_A, USER_B = '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1'
NAME = 'pdv-faithful-' + uuid.uuid4().hex[:10]


def lit(x): return "'" + str(x).replace("'", "''") + "'"
def js(x): return lit(json.dumps(x, separators=(',', ':'))) + '::jsonb'
def strip_tx(sql): return re.sub(r'(?im)^\s*(begin|commit)\s*;\s*$', '', sql)


def psql(sql, db='postgres', user='postgres', fail=False, timeout=120):
    p = subprocess.run(DOCKER + ['exec', '-i', NAME, 'psql', '-h', '127.0.0.1', '-U', user, '-d', db, '-XqAt',
                                 '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True, timeout=timeout)
    if not fail and p.returncode: raise AssertionError(p.stderr[-2000:])
    return p if fail else p.stdout.strip()


def background(sql, db):
    p = subprocess.Popen(DOCKER + ['exec', '-i', NAME, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', db, '-XqAt',
                                   '-v', 'ON_ERROR_STOP=1'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, text=True)
    p.stdin.write(sql); p.stdin.close(); return p


def wait_for(app, db):
    for _ in range(300):
        if psql(f"select count(*) from pg_stat_activity where application_name={lit(app)} and wait_event='PgSleep';", db) != '0': return
        time.sleep(.02)
    raise AssertionError('holder never reached its lock-holding sleep: ' + app)


def fingerprint(db):
    return {l for l in psql((CLONE / 'closure-fingerprint.sql').read_text(), db).split(' ') if l.split(':')[0] in CLOSURE}


def build_clone():
    subprocess.run(DOCKER + ['run', '-d', '--rm', '--network=none', '--name', NAME, '-e', 'POSTGRES_PASSWORD=' + secrets.token_urlsafe(32), IMAGE],
                   check=True, capture_output=True)
    for _ in range(120):
        if psql('select 1;', fail=True).returncode == 0 and psql("select count(*) from pg_roles where rolname='service_role';", fail=True).stdout.strip() == '1': break
        time.sleep(1)
    time.sleep(3)
    psql((CLONE / 'storage-stub.sql').read_text(), user='supabase_admin')
    failures = []
    for f in sorted(p for p in MIG.glob('*.sql') if p.name[0].isdigit() and p.stem not in CHAIN):
        r = psql(f.read_text(), fail=True)
        if r.returncode: failures.append(f.name)
    psql((CLONE / 'parity-patch.sql').read_text(), user='supabase_admin')
    return failures


def clone_db(src, dst):
    # Supabase background workers keep sessions on the source; disconnect them for the file copy.
    for _ in range(20):
        r = psql(f"select pg_terminate_backend(pid) from pg_stat_activity where datname={lit(src)} and pid<>pg_backend_pid();"
                 f"create database {dst} template {src} owner postgres;", db='template1', user='supabase_admin', fail=True)
        if r.returncode == 0: return
        time.sleep(.2)
    raise AssertionError(r.stderr)


def sess(n): return f'00000000-0000-4000-8000-{3000 + n:012}'


class Faithful(unittest.TestCase):
    """Shared clone; each test gets a fresh database copied from a template."""

    @classmethod
    def setUpClass(cls):
        try:
            cls.replay_failures = build_clone()
            clone_db('postgres', 'parity')
        except BaseException:
            subprocess.run(DOCKER + ['rm', '-f', NAME], capture_output=True); raise

    @classmethod
    def tearDownClass(cls): subprocess.run(DOCKER + ['rm', '-f', NAME], capture_output=True)

    def fresh(self, chain=True, seed=True):
        db = 't' + uuid.uuid4().hex[:8]
        clone_db('parity', db)
        if chain:
            for m in CHAIN: psql((MIG / f'{m}.sql').read_text(), db)
        if seed: psql(SEED, db)
        return db

    # ---------- helpers using the REAL service_role RPC path ----------
    def register(self, db, n, zone, terminal, org=ORG, cam=CAM):
        sid = sess(n)
        frames_seq = [{'evidenceId': f'00000000-0000-4000-9000-{n * 10 + i:012}', 'sequence': i, 'offsetMs': i * 500} for i in range(3)]
        frames = [{'evidenceId': f['evidenceId'], 'sha256': hashlib.sha256(f"{n}-{i}".encode()).hexdigest(), 'byteSize': 1000,
                   'storagePath': ''} for i, f in enumerate(frames_seq)]
        for f in frames: f['storagePath'] = f"{org}/{sid}/{f['evidenceId']}/{f['sha256']}.jpg"
        seq = {'version': 1, 'organizationId': org, 'cameraId': cam, 'sessionId': sid, 'zoneId': zone, 'branchId': BRANCH,
               'terminalId': terminal, 'startedAt': '2026-10-30T21:55:00Z', 'endedAt': '2026-10-30T21:55:01Z',
               'clock': {'status': 'unverified', 'offsetSeconds': 0, 'uncertaintyMs': None},
               'coverage': {'sessionComplete': False, 'maximumGapMs': 500}, 'frames': frames_seq}
        digest = hashlib.sha256(json.dumps(seq, separators=(',', ':')).encode()).hexdigest()
        out = psql(f"set role service_role;select pdv_temporal_reserve_upload('{org}','{sid}','{digest}',3000,{js(frames)});"
                   f"select pdv_temporal_register('{org}','{sid}','{cam}','{digest}',{js(seq)},{js(frames)});", db)
        self.assertEqual(out.split('\n'), ['t', 't'], 'real reserve/register path')
        token = psql(f"set role service_role;select token from pdv_temporal_claim('{org}','{sid}','{digest}');", db)
        poly = json.loads(psql(f"select polygon from camera_zones where id='{zone}';", db))
        visual = {'version': 1, 'digest': digest, 'sequence': seq,
                  'analysis': {'status': 'inconclusive', 'usage': {'status': 'unknown', 'provider': 'deepinfra'}},
                  'zoneContext': {'version': 1, 'profileId': PROFILE if org == ORG else '00000000-0000-4000-8000-000000000904', 'zoneId': zone,
                                  'polygonHash': hashlib.sha256(json.dumps(poly, separators=(',', ':')).encode()).hexdigest()}}
        self.assertEqual(psql(f"set role service_role;select pdv_temporal_commit('{org}','{sid}','{digest}','{token}',{js(visual)});", db), 't')
        return sid, digest, seq

    def load(self, db, sid, org=ORG):
        out = psql(f"set role service_role;select pdv_temporal_load_reconciliation_v2('{org}','{sid}');", db)
        return json.loads(out) if out else None

    def result(self, sid, digest, **over):
        r = {'version': 1, 'sessionId': sid, 'visualDigest': digest, 'status': 'inconclusive', 'reason': 'ambiguous',
             'candidateSaleKey': None, 'registeredUnits': None, 'observedUnits': None, 'difference': None,
             'checkedAt': '2026-10-30T21:56:00Z', 'partialTrackCount': 0, 'citedMovementCount': 0}
        r.update(over); return r

    def commit_sql(self, sid, fp, res, org=ORG):
        return f"select pdv_temporal_commit_reconciliation_v2('{org}','{sid}','{fp}',{js(res)});"

    def commit(self, db, sid, digest, fp=None, **over):
        fp = fp or self.load(db, sid)['fingerprint']
        return psql('set role service_role;' + self.commit_sql(sid, fp, self.result(sid, digest, **over)), db)

    def batch(self, db, sales, items, n=1):
        bid, tok = f'00000000-0000-4000-a000-{n:012}', str(uuid.uuid4())
        psql(f"update pdv_legal_sync_batches set state='committed',lease_token=null,leased_until=null where organization_id='{ORG}' and branch_code='{BRANCH}' and state='leased' and id<>'{bid}';"
             f"insert into pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to,state,lease_token,leased_until) values('{bid}','{ORG}','{BRANCH}',now()-interval '1 hour',now(),'leased','{tok}',now()+interval '10 minutes') on conflict(id) do update set state='leased',lease_token=excluded.lease_token,leased_until=excluded.leased_until;", db)
        return f"select pdv_legal_commit_prepared_batch('{ORG}','{BRANCH}','{bid}','{tok}',{js(sales)},{js(items)});"

    def sale(self, sale_id, terminal, units=2, cancelled=0, reversed_=False):
        return {'organization_id': ORG, 'branch_code': BRANCH, 'terminal_id': terminal, 'sale_id': sale_id,
                'opened_at': '2026-10-30T21:55:00-03:00', 'received_at': '2026-10-30T21:56:13-03:00',
                'reversed_at': '2026-10-30T22:10:00-03:00' if reversed_ else None, 'has_item_cancellation': cancelled > 0,
                'is_reversed': reversed_, 'has_payment_record': True, 'total_amount': 39.95, 'cancelled_amount': 0,
                'registered_units': units, 'cancelled_units': cancelled}

    def item(self, sale_id, terminal, pos, qty, cancelled=False):
        return {'organization_id': ORG, 'branch_code': BRANCH, 'terminal_id': terminal, 'sale_id': sale_id,
                'line_position': pos, 'product_code': f'SKU{pos}', 'sale_reference': None, 'quantity': qty,
                'is_cancelled': cancelled, 'moved_at': None, 'cancelled_at': None}

    def approve_timing(self, db, sid, digest, zone, terminal, n):
        poly = json.loads(psql(f"select polygon from camera_zones where id='{zone}';", db))
        ctx = {'version': 1, 'profileId': PROFILE, 'zoneId': zone, 'polygonHash': hashlib.sha256(json.dumps(poly, separators=(',', ':')).encode()).hexdigest()}
        frames = json.loads(psql(f"select frames from pdv_temporal_sessions where session_id='{sid}';", db))
        times = [{'evidenceId': f['evidenceId'], 'sha256': f['sha256'], 'capturedAt': f'2026-10-31T00:55:0{i}Z'} for i, f in enumerate(frames)]
        cal = f'00000000-0000-4000-b000-{n:012}'
        psql(f"set role service_role;insert into pdv_visual_calibrations(id,organization_id,camera_id,zone_id,profile_id,zone_polygon,branch_code,terminal_id,measured_at,clock_offset_seconds,uncertainty_ms,direction,approved,approval_reference) values('{cal}','{ORG}','{CAM}','{zone}','{PROFILE}',{js(poly)},'{BRANCH}','{terminal}',now()-interval '1 minute',0,50,'left-to-right',true,'synthetic-only');"
             f"insert into pdv_temporal_timing_proofs(organization_id,session_id,digest,calibration_id,zone_context,first_frame_at,frame_timings,uncertainty_ms,approved,approval_reference) values('{ORG}','{sid}','{digest}','{cal}',{js(ctx)},'2026-10-31T00:55:00Z',{js(times)},50,true,'synthetic-only');", db)

    def projection_is_current(self, db):
        """Invariant: a stored projection is never older than the fiscal/zone context it was computed on."""
        rows = psql("select session_id||'|'||coalesce(reconciliation_digest,'') from pdv_temporal_sessions where reconciliation is not null;", db)
        for row in filter(None, rows.split('\n')):
            sid, stored = row.split('|')
            now = self.load(db, sid)
            self.assertIsNotNone(now); self.assertEqual(stored, now['fingerprint'], f'stale projection kept for {sid}')

    # ======================= tests =======================
    def test_00_clone_matches_production_closure_and_history_drift_is_real(self):
        prod = {l for l in (CLONE / 'production-closure-fingerprint-2026-10-31.txt').read_text().split() if l.split(':')[0] in CLOSURE}
        self.assertEqual(fingerprint('parity'), prod, 'clone is not faithful for the chain closure')
        self.assertTrue(psql('show server_version;', 'parity').startswith('17.6'))
        # Repository history alone does not reproduce production: this is the drift being resolved.
        self.assertGreater(len(self.replay_failures), 0)
        for m, sha in CHAIN_SHA.items(): self.assertEqual(hashlib.sha256((MIG / f'{m}.sql').read_bytes()).hexdigest(), sha)

    def test_01_guard_aborts_before_ddl_on_production_state(self):
        db = self.fresh(chain=False, seed=False)
        before = fingerprint(db)
        r = psql((MIG / f'{CHAIN[-1]}.sql').read_text(), db, fail=True)
        self.assertNotEqual(r.returncode, 0); self.assertIn('pdv_cross_zone_missing_prerequisite_schema', r.stderr)
        self.assertEqual(psql("select count(*) from pg_proc where proname like 'pdv_temporal_%_v2';", db), '0')
        self.assertEqual(psql("select to_regclass('public.pdv_temporal_cross_zone_idx') is null;", db), 't')
        self.assertEqual(fingerprint(db), before)
        inventory = psql((ROOT / 'scripts/pdv/sql/readonly-cross-zone-prerequisites.sql').read_text(), db)
        self.assertEqual(inventory.count('|MISSING'), 14); self.assertEqual(inventory.count('|present'), 2)

    def test_02_single_transaction_chain_rolls_back_completely_and_recovers(self):
        db = self.fresh(chain=False, seed=False); before = fingerprint(db)
        body = ''.join(strip_tx((MIG / f'{m}.sql').read_text()) for m in CHAIN)
        self.assertNotIn('commit;', body.lower().replace('-- ', ''))
        psql('begin;' + body + 'rollback;', db)
        self.assertEqual(fingerprint(db), before)
        self.assertEqual(psql("select count(*) from pg_class where relname like 'pdv_visual%';", db), '0')
        # Failure injected between steps: nothing from earlier steps survives.
        mid = ''.join(strip_tx((MIG / f'{m}.sql').read_text()) for m in CHAIN[:4])
        r = psql('begin;' + mid + 'select 1/0;' + strip_tx((MIG / f'{CHAIN[4]}.sql').read_text()) + 'commit;', db, fail=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(psql("select count(*) from pg_class where relname like 'pdv_visual%';", db), '0')
        # Recovery = re-run the same single transaction.
        psql('begin;' + body + 'commit;', db)
        self.assertEqual(psql((ROOT / 'scripts/pdv/sql/readonly-cross-zone-prerequisites.sql').read_text(), db).count('|present'), 16)
        self.assertEqual(fingerprint(db) - {l for l in fingerprint(db) if l.startswith(('pdv_temporal_sessions:', 'pdv_legal_sale_'))},
                         before - {l for l in before if l.startswith(('pdv_temporal_sessions:', 'pdv_legal_sale_'))},
                         'chain must only alter pdv_temporal_sessions and fiscal triggers inside the closure')

    def test_03_reapply_is_refused_atomically_and_v2_is_idempotent(self):
        db = self.fresh()
        r = psql((MIG / f'{CHAIN[0]}.sql').read_text(), db, fail=True)
        self.assertIn('already exists', r.stderr)
        snap = fingerprint(db); psql((MIG / f'{CHAIN[-1]}.sql').read_text(), db); self.assertEqual(fingerprint(db), snap)
        self.assertEqual(psql("select count(*) from pg_trigger where tgname like '%temporal_v2';", db), '6')

    def test_04_functions_acl_rls_fk_service_role(self):
        db = self.fresh()
        rows = psql("""select p.proname||'|'||p.prosecdef||'|'||coalesce(array_to_string(p.proconfig,','),'')||'|'||
          has_function_privilege('anon',p.oid,'execute')::int||has_function_privilege('authenticated',p.oid,'execute')::int||has_function_privilege('service_role',p.oid,'execute')::int
          from pg_proc p where p.pronamespace='public'::regnamespace and (p.proname like 'pdv_visual%' or p.proname like 'pdv_temporal%') order by 1;""", db).split('\n')
        self.assertGreaterEqual(len(rows), 20)
        for r in rows:
            name, secdef, cfg, acl = r.split('|')
            self.assertEqual(secdef, 'false', name); self.assertIn('search_path=""', cfg, name); self.assertEqual(acl, '001', name)
        tables = psql("""select relname||'|'||relrowsecurity||'|'||has_table_privilege('anon',oid,'select')::int||has_table_privilege('authenticated',oid,'select')::int||has_table_privilege('authenticated',oid,'insert')::int
          ||'|'||(select count(*) from pg_policy where polrelid=c.oid) from pg_class c where relnamespace='public'::regnamespace and relkind='r' and (relname like 'pdv_visual%' or relname like 'pdv_temporal%') order by 1;""", db).split('\n')
        self.assertEqual(len(tables), 11)
        for t in tables: self.assertRegex(t, r'\|t(rue)?\|000\|0$')
        fks = psql("select string_agg(conrelid::regclass||'>'||confrelid::regclass,',' order by 1) from pg_constraint where contype='f' and (conrelid::regclass::text like 'pdv_visual%' or conrelid::regclass::text in ('pdv_temporal_timing_proofs','pdv_temporal_reconciliations'));", db)
        for edge in ['pdv_temporal_timing_proofs>pdv_visual_calibrations', 'pdv_temporal_timing_proofs>pdv_temporal_sessions',
                     'pdv_temporal_reconciliations>pdv_temporal_sessions', 'pdv_visual_calibrations>camera_zones',
                     'pdv_visual_evidence_timings>storage_assets', 'pdv_visual_jobs>operational_sessions']:
            self.assertIn(edge, fks)
        self.assertEqual(psql("select has_function_privilege('anon','private.invalidate_pdv_temporal_fiscal_v2()','execute');", db), 'f')
        self.assertEqual(psql("select count(*) from pg_policy where polname='pdv_temporal_service_only' and polpermissive=false;", db), '1')

    def test_05_tenant_isolation_with_real_jwt_claims(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE)
        claims = lambda u: f"set local role authenticated;set local request.jwt.claims={lit(json.dumps({'sub': u, 'role': 'authenticated', 'aal': 'aal1'}))};"
        for t in ['pdv_temporal_sessions', 'pdv_temporal_reconciliations', 'pdv_temporal_timing_proofs', 'pdv_visual_calibrations',
                  'pdv_visual_jobs', 'pdv_legal_sale_records', 'pdv_legal_sale_items', 'pdv_legal_camera_bindings']:
            for u in (USER_A, USER_B):
                r = psql(f'begin;{claims(u)}select count(*) from public.{t};rollback;', db, fail=True)
                self.assertIn('permission denied', r.stderr, f'{t} readable by {u}')
        for rpc in [f"pdv_temporal_load_reconciliation_v2('{ORG}','{a}')", f"pdv_temporal_reconciliation_context('{ORG}','{a}')"]:
            r = psql(f'begin;{claims(USER_A)}select {rpc};rollback;', db, fail=True); self.assertIn('permission denied', r.stderr)
        # Membership-scoped tables used by the chain: each owner only sees its own organization.
        self.assertEqual(psql(f"begin;{claims(USER_B)}select count(*) from cameras where organization_id='{ORG}';rollback;", db), '0')
        self.assertEqual(psql(f"begin;{claims(USER_B)}select count(*) from camera_zones where organization_id='{ORG}';rollback;", db), '0')
        self.assertEqual(psql(f"begin;{claims(USER_A)}select count(*) from camera_zones where organization_id='{ORG}';rollback;", db), '6')
        self.assertEqual(psql(f"begin;{claims(USER_A)}update cameras set name='x' where organization_id='{ORG_B}';select count(*) from cameras where name='x';rollback;", db), '0')
        r = psql(f"begin;set local role anon;select count(*) from pdv_temporal_sessions;rollback;", db, fail=True); self.assertIn('permission denied', r.stderr)
        # service_role with a foreign organization id never crosses the tenant boundary.
        self.assertIsNone(self.load(db, a, org=ORG_B))
        self.assertEqual(psql('set role service_role;' + self.commit_sql(a, 'x' * 32, self.result(a, da), org=ORG_B), db), 'f')

    def test_06_dual_zone_real_rpc_path_stays_inconclusive(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); b, dbb, _ = self.register(db, 2, IDEAL_ZONE, IDEAL)
        ctx = self.load(db, a)['context']['crossZone']
        self.assertTrue(ctx['multipleBindings']); self.assertEqual(len(ctx['peers']), 1); self.assertEqual(len(ctx['zones']), 6)
        self.assertEqual(ctx['peers'][0]['sequence']['terminalId'], IDEAL)
        for over in [dict(observedUnits=2), dict(candidateSaleKey='1610302832'), dict(registeredUnits=3), dict(difference=0), dict(reason='quantity_semantics')]:
            self.assertEqual(self.commit(db, a, da, **over), 'f', over)
        self.assertEqual(self.commit(db, a, da), 't'); self.assertEqual(self.commit(db, b, dbb), 't')
        legacy = json.loads(psql(f"set role service_role;select pdv_temporal_load_reconciliation('{ORG}','{a}');", db))['fingerprint']
        self.assertEqual(psql(f"set role service_role;select pdv_temporal_commit_reconciliation('{ORG}','{a}','{legacy}',{js(self.result(a, da))});", db), 'f')

    def test_07_fiscal_writer_changes_and_cancellations_invalidate_only_affected_terminal(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); b, dbb, _ = self.register(db, 2, IDEAL_ZONE, IDEAL)
        steps = [
            ('IDEAL sale import', [self.sale('1610302832', IDEAL, 3)], [self.item('1610302832', IDEAL, 1, 2), self.item('1610302832', IDEAL, 2, 1)], IDEAL),
            ('IDEAL partial cancellation', [self.sale('1610302832', IDEAL, 3, cancelled=1)], [self.item('1610302832', IDEAL, 1, 2), self.item('1610302832', IDEAL, 2, 1, True)], IDEAL),
            ('IDEAL fractional reprocess', [self.sale('1610302832', IDEAL, 2.5, cancelled=1)], [self.item('1610302832', IDEAL, 1, 1.5), self.item('1610302832', IDEAL, 2, 1, True)], IDEAL),
            ('LIFE sale import', [self.sale('1610304020', LIFE, 1)], [self.item('1610304020', LIFE, 1, 1)], LIFE),
            ('LIFE total cancellation', [self.sale('1610304020', LIFE, 1, cancelled=1, reversed_=True)], [self.item('1610304020', LIFE, 1, 1, True)], LIFE),
        ]
        hist = 0
        for n, (label, sales, items, terminal) in enumerate(steps, 1):
            self.assertEqual(self.commit(db, a, da), 't'); self.assertEqual(self.commit(db, b, dbb), 't')
            hist = int(psql('select count(*) from pdv_temporal_reconciliations;', db))
            psql('set role service_role;' + self.batch(db, sales, items, n), db)
            state = dict(r.split('|') for r in psql("select sequence->>'terminalId'||'|'||(reconciliation is null)::int from pdv_temporal_sessions;", db).split('\n'))
            self.assertEqual(state[terminal], '1', label); self.assertEqual(state[LIFE if terminal == IDEAL else IDEAL], '0', label + ' must not touch the neighbour')
            self.assertEqual(int(psql('select count(*) from pdv_temporal_reconciliations;', db)), hist, 'audit history preserved')
        # Reprocessing the same batch content never duplicates sales or items.
        psql('set role service_role;' + self.batch(db, steps[2][1], steps[2][2], 50), db)
        psql('set role service_role;' + self.batch(db, steps[2][1], steps[2][2], 51), db)
        self.assertEqual(psql("select count(*)||'/'||sum(quantity) from pdv_legal_sale_items where sale_id='1610302832';", db), '2/2.500')
        self.assertEqual(psql("select count(*) from pdv_legal_sale_records;", db), '2')

    def test_08_writer_before_cas_changes_fingerprint_when_sales_are_in_scope(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); self.register(db, 2, IDEAL_ZONE, IDEAL)
        self.approve_timing(db, a, da, LIFE_ZONE, LIFE, 1)
        old = self.load(db, a)['fingerprint']
        psql('set role service_role;' + self.batch(db, [self.sale('1610304020', LIFE, 1)], [self.item('1610304020', LIFE, 1, 1)]), db)
        self.assertEqual(len(self.load(db, a)['context']['sales']), 1)
        self.assertEqual(self.commit(db, a, da, fp=old), 'f', 'stale fingerprint must be refused')
        self.assertEqual(self.commit(db, a, da), 't'); self.projection_is_current(db)

    def test_09_writer_after_cas_waits_then_invalidates_and_rollback_preserves(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); self.register(db, 2, IDEAL_ZONE, IDEAL)
        self.approve_timing(db, a, da, LIFE_ZONE, LIFE, 1)
        holder = background("set application_name='cas-holder';begin;set role service_role;" + self.commit_sql(a, self.load(db, a)['fingerprint'], self.result(a, da)) + "select pg_sleep(1.5);commit;", db)
        wait_for('cas-holder', db)
        t0 = time.monotonic(); psql('set role service_role;' + self.batch(db, [self.sale('1610304020', LIFE, 1)], [self.item('1610304020', LIFE, 1, 1)]), db)
        self.assertGreater(time.monotonic() - t0, 0.8, 'writer must wait for the CAS holder'); holder.wait(10)
        self.assertEqual(psql(f"select reconciliation is null from pdv_temporal_sessions where session_id='{a}';", db), 't')
        self.assertEqual(psql('select count(*) from pdv_temporal_reconciliations;', db), '1')
        self.assertEqual(self.commit(db, a, da), 't'); stored = psql(f"select reconciliation_digest from pdv_temporal_sessions where session_id='{a}';", db)
        psql('begin;set role service_role;' + self.batch(db, [self.sale('1610304020', LIFE, 1, cancelled=1, reversed_=True)], [self.item('1610304020', LIFE, 1, 1, True)], 2) + 'rollback;', db)
        self.assertEqual(psql(f"select reconciliation_digest from pdv_temporal_sessions where session_id='{a}';", db), stored, 'rolled back writer must not invalidate')
        self.assertEqual(psql("select is_reversed from pdv_legal_sale_records;", db), 'f')

    def test_10_concurrent_writer_cas_and_zone_trigger_stress_no_deadlock_no_stale(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); b, dbb, _ = self.register(db, 2, IDEAL_ZONE, IDEAL)
        self.approve_timing(db, a, da, LIFE_ZONE, LIFE, 1); self.approve_timing(db, b, dbb, IDEAL_ZONE, IDEAL, 2)
        psql(f"update cameras set operational_access_enabled=true where id='{CAM}';", db)  # exercises the production zone reconciler trigger
        errors, lock, writer_lock, stats = [], threading.Lock(), threading.Lock(), {'cas_true': 0, 'cas_false': 0, 'timeouts': 0}
        def run(kind, i):
            try:
                if kind == 'writer':
                    t = LIFE if i % 2 else IDEAL; sid = f'S{i % 3}-{t}'
                    # Fiscal sync holds one lease per branch by design (pdv_legal_one_lease_per_branch_idx), so
                    # writers are serialized among themselves but race freely with CAS commits and zone edits.
                    with writer_lock: r = psql('set role service_role;' + self.batch(db, [self.sale(sid, t, 1 + i % 3)], [self.item(sid, t, 1, 1 + i % 3)], 100 + i), db, fail=True)
                elif kind == 'zone':
                    r = psql(f"update camera_zones set description='d{i}' where id='{LIFE_ZONE if i % 2 else IDEAL_ZONE}';", db, fail=True)
                else:
                    s, d = (a, da) if i % 2 else (b, dbb); l = self.load(db, s)
                    r = psql('set role service_role;' + self.commit_sql(s, l['fingerprint'], self.result(s, d)), db, fail=True)
                with lock:
                    if kind == 'cas' and not r.returncode: stats['cas_true' if r.stdout.strip() == 't' else 'cas_false'] += 1
                    if r.returncode and 'lock timeout' in r.stderr: stats['timeouts'] += 1
                if r.returncode and 'lock timeout' not in r.stderr:
                    with lock: errors.append(r.stderr[-300:])
            except Exception as e:  # noqa: BLE001
                with lock: errors.append(repr(e))
        jobs = [(k, i) for i in range(40) for k in ('writer', 'cas', 'zone')]
        with concurrent.futures.ThreadPoolExecutor(6) as pool: list(pool.map(lambda j: run(*j), jobs))
        self.assertEqual([e for e in errors if 'deadlock' in e], [], 'deadlock detected')
        self.assertEqual(errors, [])
        print(f'\nSTRESS synthetic: {stats}; 120 mixed operations, 6 workers', flush=True)
        self.assertGreater(stats['cas_true'], 0, 'stress must include successful concurrent CAS commits')
        self.assertEqual(self.commit(db, a, da), 't')  # leave a projection to check against the final context
        self.projection_is_current(db)
        self.assertEqual(psql("select count(*) from (select sale_id,count(*) from pdv_legal_sale_records group by 1 having count(*)>1) d;", db), '0')

    def test_11_terminated_backend_and_crash_recovery_leave_consistent_state(self):
        db = self.fresh(); a, da, _ = self.register(db, 1, LIFE_ZONE, LIFE); self.register(db, 2, IDEAL_ZONE, IDEAL)
        self.assertEqual(self.commit(db, a, da), 't')
        p = background("set application_name='doomed';begin;set role service_role;" + self.batch(db, [self.sale('1610304020', LIFE, 1)], [self.item('1610304020', LIFE, 1, 1)]) + "reset role;select pg_sleep(30);commit;", db)
        wait_for('doomed', db); psql("select pg_terminate_backend(pid) from pg_stat_activity where application_name='doomed';", db); p.wait(10)
        self.assertEqual(psql('select count(*) from pdv_legal_sale_records;', db), '0')
        self.assertEqual(psql(f"select reconciliation is not null from pdv_temporal_sessions where session_id='{a}';", db), 't')
        # Hard crash (SIGKILL of the cluster) between a committed writer and recovery.
        psql('set role service_role;' + self.batch(db, [self.sale('1610304020', LIFE, 1)], [self.item('1610304020', LIFE, 1, 1)], 2), db)
        subprocess.run(DOCKER + ['exec', NAME, 'bash', '-c', 'kill -9 $(head -1 /var/lib/postgresql/data/postmaster.pid)'], capture_output=True)
        for _ in range(120):
            if psql('select 1;', db, fail=True).returncode == 0: break
            time.sleep(1)
        self.assertEqual(psql('select count(*) from pdv_legal_sale_records;', db), '1')
        self.assertEqual(psql(f"select reconciliation is null from pdv_temporal_sessions where session_id='{a}';", db), 't')
        self.projection_is_current(db)

    def test_12_chain_install_under_open_fiscal_transaction_times_out_cleanly(self):
        db = self.fresh(chain=False, seed=False)
        for m in CHAIN[:-1]: psql((MIG / f'{m}.sql').read_text(), db)
        holder = background("set application_name='fiscal-holder';begin;lock table pdv_legal_sale_items in row exclusive mode;select pg_sleep(4);commit;", db)
        wait_for('fiscal-holder', db)
        r = psql((MIG / f'{CHAIN[-1]}.sql').read_text(), db, fail=True); holder.wait(10)
        self.assertIn('lock timeout', r.stderr)
        self.assertEqual(psql("select count(*) from pg_proc where proname like 'pdv_temporal_%_v2';", db), '0')
        psql((MIG / f'{CHAIN[-1]}.sql').read_text(), db)
        self.assertEqual(psql("select count(*) from pg_proc where proname like 'pdv_temporal_%_v2';", db), '3')

    def test_13_rollback_script_restores_production_state_and_guards_data(self):
        db = self.fresh(chain=False, seed=False); before = fingerprint(db)
        for m in CHAIN: psql((MIG / f'{m}.sql').read_text(), db)
        rollback = (CLONE / 'rollback-cross-zone-chain.sql').read_text()
        psql(rollback, db); self.assertEqual(fingerprint(db), before)
        self.assertEqual(psql((ROOT / 'scripts/pdv/sql/readonly-cross-zone-prerequisites.sql').read_text(), db).count('|MISSING'), 14)
        # Data guard: rows in a chain table block the rollback unless explicitly acknowledged.
        for m in CHAIN: psql((MIG / f'{m}.sql').read_text(), db)
        psql(SEED, db); psql(f"insert into pdv_visual_pilot_gates values('{ORG}',false);", db)
        r = psql(rollback, db, fail=True); self.assertIn('pdv_chain_rollback_would_discard_rows', r.stderr)
        self.assertEqual(psql("select to_regclass('public.pdv_visual_jobs') is not null;", db), 't')
        psql(rollback.replace("set local statement_timeout = '30s';", "set local statement_timeout = '30s';set local pdv.rollback_discard_chain_rows='confirmed';"), db)
        self.assertEqual(psql("select to_regclass('public.pdv_visual_jobs') is null;", db), 't')
        # The chain can be re-installed after a rollback (recovery path).
        for m in CHAIN: psql((MIG / f'{m}.sql').read_text(), db)
        self.assertEqual(psql("select count(*) from pg_trigger where tgname like '%temporal_v2';", db), '6')

    def test_14_expected_post_install_fingerprint(self):
        db = self.fresh(seed=False)
        expected = {l for l in (CLONE / 'expected-closure-fingerprint-after-chain.txt').read_text().split() if l.split(':')[0] in CLOSURE}
        self.assertEqual(fingerprint(db), expected)

    def test_15_generated_single_transaction_file_installs_expected_state(self):
        import tempfile
        db = self.fresh(chain=False, seed=False)
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / 'chain.sql'
            subprocess.run(['python3', str(CLONE / 'build-chain-transaction.py'), str(out)], check=True, capture_output=True)
            sql = out.read_text()
        self.assertNotIn('20261028134816', sql.split('-- ====')[0] + ''.join(l for l in sql.splitlines() if l.startswith('-- ====')))
        psql(sql, db)
        expected = {l for l in (CLONE / 'expected-closure-fingerprint-after-chain.txt').read_text().split() if l.split(':')[0] in CLOSURE}
        self.assertEqual(fingerprint(db), expected)
        self.assertEqual(psql((ROOT / 'scripts/pdv/sql/readonly-cross-zone-prerequisites.sql').read_text(), db).count('|present'), 16)


SEED = (CLONE / 'synthetic-seed.sql').read_text() if (CLONE / 'synthetic-seed.sql').exists() else ''

if __name__ == '__main__':
    unittest.main(verbosity=2)
