-- Realtime for member-scoped Protect operational rows only. Existing RLS remains unchanged.
do $$
declare t text;
begin
  foreach t in array array['protect_devices','protect_occurrences','protect_health_incidents'] loop
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I',t);
    end if;
  end loop;
end $$;
