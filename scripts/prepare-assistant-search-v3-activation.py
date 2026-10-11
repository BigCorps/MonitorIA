"""Generate reviewable SQL, NEVER connect/apply. No credentials or remote DSN.
All production steps still require the owner's separate operational approval.
"""
import argparse, hashlib, json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
FILES=['20261010190245_assistant_hybrid_search_v3.sql','20261010210302_assistant_search_v3_activation_guards.sql','20261010220258_assistant_search_v3_automatic_enrollment.sql']

def prepare(output):
    statements=[];metadata=[];records=[];sources=[]
    for name in FILES:
        raw=(ROOT/'supabase/migrations'/name).read_bytes()
        source=raw.decode('utf8');sources.append((name,source))
        version,label=name[:-4].split('_',1)
        # Each source is preserved. Strip only its known outer transaction for
        # one atomic reviewed deployment, including the migration history rows.
        begin=source.index('begin;');end=source.rindex('commit;')
        if source[end+7:].strip():raise ValueError('unexpected transaction suffix')
        statements.append(source[:begin]+source[begin+6:end])
        quoted=source.replace("'","''")
        records.append(f"insert into supabase_migrations.schema_migrations(version,name,statements) values ('{version}','{label}',array['{quoted}']);")
        metadata.append({'file':name,'sha256':hashlib.sha256(raw).hexdigest()})
    guard="""begin;
set local lock_timeout='2s';
set local statement_timeout='120s';
-- Serialize migration runners before inspecting their history snapshot.
lock table supabase_migrations.schema_migrations in share row exclusive mode;
do $$
declare fingerprint text; n integer;
begin
  select count(*),md5(string_agg(version||':'||coalesce(name,'')||':'||md5(coalesce(array_to_string(statements,E'\\n'),'')),E'\\n' order by version))
    into n,fingerprint from supabase_migrations.schema_migrations;
  if n<>153 or fingerprint<>'bd5a8c218e2171af91dcfe36f1744a4f' then
    raise exception 'migration_history_changed_reinspect_before_activation'; end if;
  if current_setting('server_version_num')::integer/10000<>17 then raise exception 'postgres_major_changed'; end if;
  if not exists(select 1 from pg_extension where extname='vector' and extversion='0.8.2') then raise exception 'vector_version_changed'; end if;
end; $$;
"""
    output.mkdir(parents=True,exist_ok=True)
    # Validate exact canonical sources inside the SAME transaction, before COMMIT.
    validations=[]
    for name,source in sources:
        version,label=name[:-4].split('_',1)
        source=source.replace("'","''")
        if '$reviewed_sources$' in source:raise ValueError('review_delimiter_collision')
        validations.append(f"if not exists(select 1 from supabase_migrations.schema_migrations where version='{version}' and name='{label}' and statements=array['{source}']::text[]) then raise exception 'migration_source_mismatch_{version}'; end if;")
    final="\ndo $reviewed_sources$begin\nif (select count(*) from supabase_migrations.schema_migrations)<>156 then raise exception 'migration_final_count_mismatch'; end if;\n"+'\n'.join(validations)+"\nend; $reviewed_sources$;\ncommit;\n"
    (output/'apply-reviewed.sql').write_text(guard+'\n'.join(statements+records)+final)
    bundle_sha=hashlib.sha256((output/'apply-reviewed.sql').read_bytes()).hexdigest()
    (output/'bundle-sha256.txt').write_text(bundle_sha+'  apply-reviewed.sql\n')
    (output/'checksums.json').write_text(json.dumps(metadata,indent=2)+'\n')
    return metadata

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--output',default='work/activation-review');args=parser.parse_args()
    print(json.dumps({'preparedOnly':True,'files':prepare((ROOT/args.output).resolve()),'authorizationRequired':'production migration, scheduling, backfill, flags; no remote action executed'},indent=2))
