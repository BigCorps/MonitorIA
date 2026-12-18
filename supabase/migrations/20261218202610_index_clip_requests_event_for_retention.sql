-- Avoid repeated full scans on the FK cascade during normal trial/retention purges.
-- Only add a lookup index; do not change retention, rows, privileges or triggers.
-- Fail promptly instead of blocking operational writers if the table is busy.
set local lock_timeout = '1s';
set local statement_timeout = '8s';
create index clip_requests_event_idx on public.clip_generation_requests (event_id);
