-- One active sale-level lease per worker, even if two timers overlap.
create unique index pdv_v4_multipart_one_active_worker on public.pdv_v4_multipart_results(organization_id,agent_id,camera_id)
where status in ('claimed','review_pending','reviewing');
