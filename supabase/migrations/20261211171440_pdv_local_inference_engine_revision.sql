alter table public.pdv_local_inference_results
 add column engine_revision text not null default 'qwen-v1' check(engine_revision in ('qwen-v1','hybrid-v1')),
 add column previous_report jsonb check(previous_report is null or pg_column_size(previous_report)<=40000);
