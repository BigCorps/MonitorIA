create unique index pdv_local_inference_one_active_claim on public.pdv_local_inference_results(agent_id) where status='claimed';
