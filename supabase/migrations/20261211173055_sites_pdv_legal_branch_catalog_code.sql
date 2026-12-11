alter table public.sites add column if not exists pdv_legal_branch_code text check(pdv_legal_branch_code is null or pdv_legal_branch_code ~ '^[1-9][0-9]{0,9}$');
create unique index if not exists sites_pdv_legal_branch_code_unique on public.sites(organization_id,pdv_legal_branch_code) where pdv_legal_branch_code is not null;
comment on column public.sites.pdv_legal_branch_code is 'Informational PDV Legal branch identifier; never grants API, terminal, capture or analysis authorization.';
