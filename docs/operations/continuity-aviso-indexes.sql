-- For live databases run one statement per request outside transaction blocks.
-- Before proceeding check that the index is valid, ready and matches the definition.
-- On regressions drop only the new affected index concurrently, after approval.
CREATE INDEX CONCURRENTLY IF NOT EXISTS interaction_groups_open_camera_time_idx ON public.interaction_groups (camera_id,last_event_at) WHERE status='open';

CREATE INDEX CONCURRENTLY IF NOT EXISTS events_aviso_recent_idx ON public.events (created_at,id) WHERE deleted_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS events_session_nonidle_idx ON public.events (operational_session_id) WHERE operational_session_id IS NOT NULL AND session_status IS DISTINCT FROM 'closed_by_inactivity';

CREATE INDEX CONCURRENTLY IF NOT EXISTS pdv_sale_clips_aviso_recent_idx ON public.pdv_sale_clips (analysis_saved_at,id) WHERE status='ready' AND local_module_id IS NULL;
