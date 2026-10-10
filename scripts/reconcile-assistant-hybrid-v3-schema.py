"""Offline reconstruction from read-only catalog exports; never accepts remote DSN.

Inputs in --input: remote-history.json, remote-catalog.json, remote-functions.json,
remote-sequences.json, remote-platform.json, remote-role-metadata.json,
remote-database-settings.json, remote-database-locale.json. Raw exports are scratch only.
No repair, historical migration edits, provider calls, customer rows or db push.
"""
from __future__ import annotations
import argparse, hashlib, importlib.util, json, os, re, time
from pathlib import Path
import psycopg
from psycopg import sql
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('native',ROOT/'scripts/validate-assistant-hybrid-v3-native.py')
native=importlib.util.module_from_spec(spec);spec.loader.exec_module(native)
def qualified(schema,name):return sql.Identifier(schema,name).as_string()
def digest(text):return hashlib.sha256(text.encode()).hexdigest()
def load(folder,name):return json.loads((folder/name).read_text())

def reconcile(history):
    local=list((ROOT/'supabase/migrations').glob('20*.sql'))
    versions={p.name.split('_',1)[0]:p for p in local}
    names={p.stem.split('_',1)[1]:p for p in local}
    matched=set();rows=[]
    for entry in history:
        p=versions.get(entry['version']) or names.get(entry['name'])
        if p:matched.add(p.name)
        remote='\n'.join(entry['statements'] or [])
        rows.append({'version':entry['version'],'name':entry['name'],'local':p.name if p else None,
          'matchBasis':'version' if entry['version'] in versions else 'name' if p else 'unmatched',
          'remoteSqlAvailable':bool(entry['statements']),'remoteSha256':digest(remote) if remote else None,
          'localSha256':hashlib.sha256(p.read_bytes()).hexdigest() if p else None,
          'byteEqual':bool(p and remote and p.read_bytes()==remote.encode('utf8'))})
        if not p:
            pattern=r'create\s+(?:or\s+replace\s+)?(?:function|table(?:\s+if\s+not\s+exists)?)\s+([\w.]+)'
            symbols=set(re.findall(pattern,remote,re.I));candidates=[]
            for candidate in local:
                common=symbols & set(re.findall(pattern,candidate.read_text(),re.I))
                if common:candidates.append({'local':candidate.name,'sharedObjectNames':sorted(common)})
            rows[-1]['objectOverlapCandidates']=sorted(candidates,key=lambda x:(-len(x['sharedObjectNames']),x['local']))[:3]
    return {'localTimestampFiles':len(local),'remoteRecords':len(history),'entries':rows,
      'localUnmatched':[p.name for p in local if p.name not in matched],
      'interpretation':'Name/version association is not proof of equal SQL; no inferred repairs or renames.'}

def execute(c,statement):c.execute(statement,prepare=False)
def restore(c,cat,functions,sequences,platform,history):
    execute(c,native.BOOTSTRAP)
    execute(c,'create schema private; create extension if not exists "uuid-ossp" with schema extensions; set check_function_bodies=off; set search_path=public,extensions;')
    # Metadata only: preserve the recorded history for comparison, never execute it.
    execute(c,'create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text,name text,statements text[]);')
    for h in history:c.execute('insert into supabase_migrations.schema_migrations values(%s,%s,%s)',[h['version'],h['name'],h['statements']])
    for e in cat['enums']:
        execute(c,sql.SQL('create type {} as enum ({})').format(sql.Identifier(e['schema'],e['name']),sql.SQL(',').join(map(sql.Literal,e['labels']))))
    for r in cat['relations']:
        if r['kind']!='r':continue
        columns=[]
        for a in cat['columns']:
            if (a['schema'],a['table'])!=(r['schema'],r['name']):continue
            part=sql.Identifier(a['name']).as_string()+' '+a['type']
            if a['identity']:part+=' generated '+('always' if a['identity']=='a' else 'by default')+' as identity'
            if a['generated']:part+=' generated always as ('+a['default']+') stored'
            if a['notNull']:part+=' not null'
            columns.append(part)
        execute(c,'create table '+qualified(r['schema'],r['name'])+' ('+','.join(columns)+')')
    for s in sequences:
        execute(c,'create sequence if not exists '+qualified(s['schema'],s['name'])+' as '+s['type'])
        execute(c,'alter sequence '+qualified(s['schema'],s['name'])+f" increment {int(s['increment'])} minvalue {int(s['min'])} maxvalue {int(s['max'])} start {int(s['start'])} cache {int(s['cache'])} "+('cycle' if s['cycle'] else 'no cycle'))
        owned=s.get('ownedBy')
        if owned and owned['dependencyType']=='a':execute(c,'alter sequence '+qualified(s['schema'],s['name'])+' owned by '+sql.Identifier(owned['schema'],owned['table'],owned['column']).as_string())
    for f in platform['functions']:execute(c,f['definition'])
    for f in functions:execute(c,f['definition'])
    for a in cat['columns']:
        if a['default'] and not a['generated'] and not a['identity']:
            execute(c,'alter table '+qualified(a['schema'],a['table'])+' alter column '+sql.Identifier(a['name']).as_string()+' set default '+a['default'])
    # Unique/PK constraints before FKs; catalog snapshot definitions are authoritative.
    for kind in ['p','u','c','x','f']:
        for x in cat['constraints']:
            if x['type']!=kind:continue
            definition=x['definition']
            if not x['validated'] and kind in ['c','f'] and 'NOT VALID' not in definition:definition+=' NOT VALID'
            execute(c,'alter table '+qualified(x['schema'],x['table'])+' add constraint '+sql.Identifier(x['name']).as_string()+' '+definition)
    for x in cat['indexes']:
        exists=c.execute('select to_regclass(%s)',[qualified(x['schema'],x['name'])]).fetchone()[0]
        if not exists:execute(c,x['definition'])
    views=[r for r in cat['relations'] if r['kind']=='v']
    while views:
        progress=False
        for r in views[:]:
            try:execute(c,'create view '+qualified(r['schema'],r['name'])+' as '+r['view'])
            except psycopg.errors.UndefinedTable:continue
            views.remove(r);progress=True
        if not progress:raise RuntimeError('unresolved view dependencies')
    for r in cat['relations']:
        if r['options']:execute(c,'alter '+('view' if r['kind']=='v' else 'table')+' '+qualified(r['schema'],r['name'])+' set ('+','.join(r['options'])+')')
    role_names=set()
    acl_items=[]
    for obj in cat['schemas']:acl_items.append(('schema',sql.Identifier(obj['name']).as_string(),obj['acl']))
    for obj in cat['relations']:acl_items.append(('sequence' if obj['kind']=='S' else 'table',qualified(obj['schema'],obj['name']),obj['acl']))
    for obj in cat['functions']:acl_items.append(('function',qualified(obj['schema'],obj['name'])+'('+obj['args']+')',obj['acl']))
    for _,_,acl in acl_items:
        for role,priv in parse_acl(acl):
            if role!='public':role_names.add(role)
    for p in cat['policies']:role_names.update(r for r in p['roles'] if r!='public')
    role_names.update(d['role'] for d in cat['defaultAcls'])
    for role in sorted(role_names):
        if not c.execute('select 1 from pg_roles where rolname=%s',[role]).fetchone():execute(c,sql.SQL('create role {}').format(sql.Identifier(role)))
    # Clear permissive bootstrap defaults before applying observed ACLs.
    for kind,target,acl in acl_items:
        if acl is None:continue # preserve actual PostgreSQL defaults, including NULL ACL
        if kind=='schema':
            owner=next(s['owner'] for s in cat['schemas'] if sql.Identifier(s['name']).as_string()==target)
            execute(c,sql.SQL('set role {}').format(sql.Identifier(owner)))
        for role in {'public','anon','authenticated','service_role',*role_names}:
            execute(c,'revoke all on '+kind+' '+target+' from '+sql.Identifier(role).as_string())
        for role,privileges in parse_acl(acl):
            for letter,grantable in privileges:
                execute(c,'grant '+ACL_PRIVILEGES[letter]+' on '+kind+' '+target+' to '+sql.Identifier(role).as_string()+(' with grant option' if grantable else ''))
        if kind=='schema':execute(c,'reset role')
    for a in cat['columns']:
        if not a['acl']:continue
        for role,privileges in parse_acl(a['acl']):
            for letter,grantable in privileges:
                execute(c,'grant '+ACL_PRIVILEGES[letter]+' ('+sql.Identifier(a['name']).as_string()+') on '+qualified(a['schema'],a['table'])+' to '+sql.Identifier(role).as_string()+(' with grant option' if grantable else ''))
    for p in cat['policies']:
        command={'*':'all','r':'select','a':'insert','w':'update','d':'delete'}[p['command']]
        q='create policy '+sql.Identifier(p['name']).as_string()+' on '+qualified(p['schema'],p['table'])+' as '+('permissive' if p['permissive'] else 'restrictive')+' for '+command+' to '+','.join(sql.Identifier(r).as_string() for r in p['roles'])
        if p['using']:q+=' using ('+p['using']+')'
        if p['check']:q+=' with check ('+p['check']+')'
        execute(c,q)
    for r in cat['relations']:
        if r['kind']!='r':continue
        if r['rls']:execute(c,'alter table '+qualified(r['schema'],r['name'])+' enable row level security')
        if r['forceRls']:execute(c,'alter table '+qualified(r['schema'],r['name'])+' force row level security')
    for t in cat['triggers']+(platform['triggers'] or []):
        execute(c,t['definition'])
        if t['enabled']!='O':execute(c,'alter table '+qualified(t['schema'],t['table'])+' '+{'D':'disable','R':'enable replica','A':'enable always'}[t['enabled']]+' trigger '+sql.Identifier(t['name']).as_string())
    for d in cat['defaultAcls']:
        prefix='alter default privileges for role '+sql.Identifier(d['role']).as_string()
        if d['schema']:prefix+=' in schema '+sql.Identifier(d['schema']).as_string()
        kind={'r':'tables','S':'sequences','f':'functions'}[d['type']]
        for role in {'public','anon','authenticated','service_role',*role_names}:
            execute(c,prefix+' revoke all on '+kind+' from '+sql.Identifier(role).as_string())
        for role,privileges in parse_acl(d['acl']):
            for letter,grantable in privileges:
                execute(c,prefix+' grant '+ACL_PRIVILEGES[letter]+' on '+kind+' to '+sql.Identifier(role).as_string()+(' with grant option' if grantable else ''))
    execute(c,'set check_function_bodies=on')
    c.execute("select set_config('search_path',%s,false)",[cat['searchPath']])

ACL_PRIVILEGES={'a':'INSERT','r':'SELECT','w':'UPDATE','d':'DELETE','D':'TRUNCATE','x':'REFERENCES','t':'TRIGGER','m':'MAINTAIN','X':'EXECUTE','U':'USAGE','C':'CREATE'}
def parse_acl(acl):
    if not acl:return []
    result=[]
    for entry in acl.strip('{}').split(','):
        role,rest=entry.split('=',1);letters=rest.split('/',1)[0]
        privileges=[];i=0
        while i<len(letters):
            letter=letters[i];grantable=i+1<len(letters) and letters[i+1]=='*';privileges.append((letter,grantable));i+=2 if grantable else 1
        result.append((role.strip('"') or 'public',privileges))
    return result

def restore_roles(c,metadata):
    # These are role attributes/memberships, never passwords or login secrets.
    for m in metadata['memberships']:
        role=m['role']
        if not c.execute('select 1 from pg_roles where rolname=%s',[role]).fetchone():execute(c,sql.SQL('create role {}').format(sql.Identifier(role)))
        execute(c,'grant '+sql.Identifier(role).as_string()+' to '+sql.Identifier(m['member']).as_string()+' with admin '+str(m['admin']).lower()+', inherit '+str(m['inherit']).lower()+', set '+str(m['set']).lower())
    # Retain bootstrap superuser only until all other role attributes are set.
    for r in sorted(metadata['roles'],key=lambda r:r['name']=='postgres'):
        options=[]
        for field,keyword in [('superuser','superuser'),('inherit','inherit'),('bypassRls','bypassrls'),('canLogin','login'),('createDb','createdb'),('createRole','createrole')]:options.append(('' if r[field] else 'no')+keyword)
        execute(c,'alter role '+sql.Identifier(r['name']).as_string()+' '+' '.join(options))
    observed=c.execute("select rolname,rolsuper,rolinherit,rolbypassrls,rolcanlogin,rolcreatedb,rolcreaterole from pg_roles where rolname=any(%s)",[[r['name'] for r in metadata['roles']]]).fetchall()
    for row in observed:
        expected=next(r for r in metadata['roles'] if r['name']==row[0])
        values=tuple(expected[k] for k in ['superuser','inherit','bypassRls','canLogin','createDb','createRole'])
        if tuple(row[1:])!=values:raise ValueError('role attributes mismatch')
    for m in metadata['memberships']:
        actual=c.execute('select admin_option,inherit_option,set_option from pg_auth_members where roleid=(select oid from pg_roles where rolname=%s) and member=(select oid from pg_roles where rolname=%s)',[m['role'],m['member']]).fetchone()
        if actual!=(m['admin'],m['inherit'],m['set']):raise ValueError('role membership mismatch')

def compare(remote,local):
    result={}
    for category,keys in [('schemas',['name']),('defaultAcls',['role','schema','type']),('relations',['schema','name']),('columns',['schema','table','name']),('constraints',['schema','table','name']),('indexes',['schema','table','name']),('sequences',['schema','name']),('enums',['schema','name']),('policies',['schema','table','name']),('triggers',['schema','table','name']),('functions',['schema','name','args'])]:
        a={tuple(x[k] for k in keys):x for x in remote[category] or []};b={tuple(x[k] for k in keys):x for x in local[category] or []}
        differences=[]
        for key in sorted(set(a)|set(b),key=str):
            if key not in a or key not in b:differences.append({'key':key,'missing':'local' if key not in b else 'remote'});continue
            fields={k:{'remote':a[key].get(k),'local':b[key].get(k)} for k in set(a[key])|set(b[key]) if a[key].get(k)!=b[key].get(k)}
            if fields:differences.append({'key':key,'fields':fields})
        result[category]={'remoteCount':len(a),'localCount':len(b),'differences':differences}
    return result

def ensure_equivalent(comparison):
    if any(v['differences'] for v in comparison.values()):raise ValueError('catalog mismatch; migration checks blocked')

def main():
    if not __debug__:raise ValueError('validation requires Python assertions enabled')
    parser=argparse.ArgumentParser();parser.add_argument('--input',default='work');parser.add_argument('--output',default='work/reconciled-native')
    parser.add_argument('--benchmark',action='store_true',help='fixed isolated 4009-vector/40-sample measurement; no provider or stress load')
    parser.add_argument('--activation-guards',action='store_true',help='test pending follow-up activation guards locally only')
    parser.add_argument('--load-test',action='store_true',help='bounded synthetic concurrency/cancellation suite locally only')
    parser.add_argument('--http-test',action='store_true',help='real isolated PostgREST JWT/RLS HTTP tests, no Auth/Storage service claims')
    args=parser.parse_args()
    folder=(ROOT/args.input).resolve();out=(ROOT/args.output).resolve();out.mkdir(parents=True,exist_ok=True)
    history=load(folder,'remote-history.json');cat=load(folder,'remote-catalog.json');functions=load(folder,'remote-functions.json')
    sequences=load(folder,'remote-sequences.json');platform=load(folder,'remote-platform.json')
    role_metadata=load(folder,'remote-role-metadata.json')
    db_settings=load(folder,'remote-database-settings.json');db_locale=load(folder,'remote-database-locale.json')
    # Reject incomplete/mismatched exports before running anything.
    if len(history)!=153 or len(functions)!=len(cat['functions']):raise ValueError('incomplete exports')
    for f in functions:
        entry=next(x for x in cat['functions'] if (x['schema'],x['name'],x['args'])==(f['schema'],f['name'],f['args']))
        if hashlib.md5(f['definition'].encode()).hexdigest()!=entry['definitionHash']:raise ValueError('function changed during export')
    fingerprint=hashlib.md5('\n'.join(h['version']+':'+h['name']+':'+hashlib.md5('\n'.join(h['statements'] or []).encode()).hexdigest() for h in history).encode()).hexdigest()
    if fingerprint!=cat['historyFingerprint']:raise ValueError('history changed during export')
    report={'sourceSha':'e9d5e89c409c5a91615ed10b6b5461bc6e0a20a9','catalogCapturedAt':cat['capturedAt'],'historyFingerprint':fingerprint,'reconciliation':reconcile(history),'method':'current catalog reconstruction; history stored as metadata, NOT inferred replay','platformLimitations':['Auth/Storage dependency tables synthetic; auth uid/jwt/role and product hooks observed','Supabase services, vault, extension ACLs, pool/API not reproduced; privileged platform role grants outside app scope not copied','No table rows/customer data copied; no paid provider calls']}
    socket=out/'socket';socket.mkdir(exist_ok=True);name=f'monitoria-v3-reconciled-{os.getpid()}'
    try:
        # PostgreSQL's bootstrap superuser cannot be demoted. Use a separate
        # local bootstrap identity so product owner postgres can match production.
        native.docker('run','-d','--name',name,'--network','none','--mount',f'type=bind,src={socket},dst=/var/run/postgresql','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_USER=monitoria_test_admin',native.IMAGE)
        for _ in range(100):
            try:
                with psycopg.connect(host=str(socket),dbname='postgres',user='monitoria_test_admin',autocommit=True) as c:
                    if not c.execute("select current_setting('listen_addresses')").fetchone()[0]:time.sleep(.2);continue
                    c.execute('create role postgres login superuser createdb createrole');break
            except psycopg.OperationalError:time.sleep(.2)
        else:raise RuntimeError('native PostgreSQL unavailable')
        with native.connect(socket,'postgres') as c:
            q=sql.SQL('create database monitoria_schema template template0 encoding {} lc_collate {} lc_ctype {} locale_provider ').format(sql.Literal(db_settings['encoding']),sql.Literal(db_settings['collation']),sql.Literal(db_settings['ctype']))
            if db_settings['provider']=='i':q+=sql.SQL('icu icu_locale {}').format(sql.Literal(db_locale['locale']))
            elif db_settings['provider']=='c':q+=sql.SQL('libc')
            else:raise ValueError('unsupported locale provider')
            execute(c,q)
        with native.connect(socket,'monitoria_schema') as c:
            restore(c,cat,functions,sequences,platform,history)
            restore_roles(c,role_metadata)
            report['roleAttributesAndMemberships']={'roles':len(role_metadata['roles']),'memberships':len(role_metadata['memberships']),'matched':True,'postgresSuperuser':False,'postgresBypassRls':True}
            local=c.execute((ROOT/'scripts/assistant-hybrid-v3-catalog.sql').read_text()).fetchone()[0]
            (out/'local-catalog.json').write_text(json.dumps(local,indent=2)+'\n')
            report['comparison']=compare(cat,local)
            report['postgres']=c.execute('select version()').fetchone()[0]
            locale=c.execute("select datcollate,datctype,pg_encoding_to_char(encoding),datlocprovider,datlocale,datcollversion,current_setting('default_text_search_config') from pg_database where datname=current_database()").fetchone()
            report['databaseLocale']={'remote':{**db_settings,**db_locale},'local':dict(zip(['collation','ctype','encoding','provider','locale','collation_version','text_search_config'],locale))}
            for key in ['collation','ctype','encoding','provider','locale','text_search_config']:
                if report['databaseLocale']['remote'][key]!=report['databaseLocale']['local'][key]:raise ValueError('database locale mismatch')
        ensure_equivalent(report['comparison'])
        source=native.MIGRATION.read_text();report['migrationSha256']=hashlib.sha256(native.MIGRATION.read_bytes()).hexdigest();report['migration']=native.migration_locks_and_atomicity(socket,source)
        with native.connect(socket,'postgres') as c:c.execute('create database monitoria_corrected template monitoria_schema')
        with native.connect(socket,'monitoria_corrected') as c:
            if args.activation_guards:
                guards=ROOT/'supabase/migrations/20261010210302_assistant_search_v3_activation_guards.sql'
                prepare_spec=importlib.util.spec_from_file_location('prepare',ROOT/'scripts/prepare-assistant-search-v3-activation.py')
                prepare=importlib.util.module_from_spec(prepare_spec);prepare_spec.loader.exec_module(prepare)
                prepare.prepare(out/'activation-review');bundle=(out/'activation-review/apply-reviewed.sql').read_text()
                failing=bundle.rsplit('commit;',1)[0]+"do $$begin raise exception 'injected_activation_failure'; end;$$; commit;"
                try:execute(c,failing)
                except psycopg.Error:c.execute('rollback')
                else:raise AssertionError('expected activation rollback')
                assert c.execute("select count(*) from information_schema.columns where table_schema='public' and table_name='events' and column_name='assistant_embedding_hash'").fetchone()[0]==0
                assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==153
                execute(c,bundle)
                assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==153+len(prepare.FILES)
                report['activationBundle']='all three pending files + history atomic; injected late error rolls all back; applied locally with OFF/empty allowlist/automatic enrollment OFF'
                report['activationGuardsSha256']=hashlib.sha256(guards.read_bytes()).hexdigest()
                assert c.execute('select organization_ids from private.assistant_embedding_control_v3').fetchone()[0]==[]
                # Test fixtures, never a remote enablement. Controls remain OFF.
                c.execute('update private.assistant_embedding_control_v3 set organization_ids=%s',[[native.ORG]])
            else:execute(c,source)
            native.seed(c)
            if args.activation_guards:
                # Explicit synthetic legacy entitlement for the existing queue tests.
                c.execute('insert into public.billing_accounts(organization_id,entitlement_enforcement_enabled) values(%s,false) on conflict(organization_id) do update set entitlement_enforcement_enabled=false',[native.ORG])
                auto_spec=importlib.util.spec_from_file_location('automatic',ROOT/'scripts/validate-assistant-automatic-enrollment-v3.py')
                automatic=importlib.util.module_from_spec(auto_spec);auto_spec.loader.exec_module(automatic)
                report['automaticEnrollmentChecks']=automatic.run(native,c)
            if args.activation_guards:
                activation_spec=importlib.util.spec_from_file_location('activation',ROOT/'scripts/validate-assistant-activation-v3.py')
                activation=importlib.util.module_from_spec(activation_spec);activation_spec.loader.exec_module(activation)
                report['activationChecks']=activation.run(native,c,socket,'monitoria_corrected')
            if args.http_test:
                if not args.activation_guards:raise ValueError('HTTP suite requires activation guards')
                http_spec=importlib.util.spec_from_file_location('http_test',ROOT/'scripts/http-assistant-hybrid-v3.py')
                http_test=importlib.util.module_from_spec(http_spec);http_spec.loader.exec_module(http_test)
                report['httpTest']=http_test.run(native,socket,'monitoria_corrected',c,out)
            spec=importlib.util.spec_from_file_location('semantic_v2',ROOT/'scripts/validate-assistant-semantic-v2-native.py')
            semantic_v2=importlib.util.module_from_spec(spec);spec.loader.exec_module(semantic_v2)
            report['semanticV2Checks']=semantic_v2.run(native,c)
            if args.benchmark:report['benchmark']=native.benchmark(c,source,out,'reconciled',40)
            if args.load_test:
                load_spec=importlib.util.spec_from_file_location('load_test',ROOT/'scripts/load-assistant-hybrid-v3.py')
                load_test=importlib.util.module_from_spec(load_spec);load_spec.loader.exec_module(load_test)
                report['loadTest']=load_test.run(native,socket,'monitoria_corrected',c)
            report['checks']=native.validate(c,socket,'monitoria_corrected')
        report['success']=True
    finally:
        (out/'report.json').write_text(json.dumps(report,indent=2)+'\n')
        native.docker('rm','-f','-v',name)
    print(json.dumps({'success':report['success'],'differences':{k:len(v['differences']) for k,v in report['comparison'].items()},'checks':report['checks']},indent=2))
if __name__=='__main__':main()
