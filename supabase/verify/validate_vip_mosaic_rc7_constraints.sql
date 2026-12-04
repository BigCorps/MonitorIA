-- Run as separate autocommit statements after the RC.7 migrations.
-- Validation reads the tables without the write lock used to replace a constraint.
set lock_timeout = '3s';
set statement_timeout = '5min';
alter table public.operational_alerts validate constraint operational_alerts_alert_code_check;
alter table public.aviso_rules validate constraint aviso_rules_alert_code_check;
alter table public.aviso_rules validate constraint aviso_code_kind;
alter table public.aviso_rules validate constraint aviso_vip_mosaic_recovery_push;
reset statement_timeout;
reset lock_timeout;
