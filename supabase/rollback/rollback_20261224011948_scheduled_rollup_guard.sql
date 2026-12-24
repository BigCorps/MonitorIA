-- Revert web first. The only data removed are the three scheduling markers.
set local lock_timeout = '1s';
drop function public.run_monitoria_scheduled_rollup_v1(text);
drop function private.monitoria_rollup_days(timestamptz,date);
drop table private.monitoria_rollup_progress;
