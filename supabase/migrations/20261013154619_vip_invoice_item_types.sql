-- Corrige a compatibilidade entre a cobrança VIP Gate 4 e os tipos
-- de itens da fatura existentes. Não altera valores, contratos ou acessos.
-- Diagnosticado via Postgres SQLSTATE 23514 em 2026-10-13.
--
-- O snapshot de proposta e a fatura são criados pela RPC privilegiada
-- accept_vip_proposal_v1; a constraint ainda não aceitava os tipos
-- 'vip_contract_base' e 'vip_contract_excess'.
--
-- Migration única e transacional: não reescrever migrations anteriores.
do $$
declare
  previous_definition text;
begin
  perform pg_catalog.set_config('lock_timeout', '2s', true);

  select pg_catalog.pg_get_constraintdef(oid)
    into previous_definition
  from pg_catalog.pg_constraint
  where conrelid = 'public.billing_invoice_items'::pg_catalog.regclass
    and conname = 'billing_invoice_items_item_type_check';

  if previous_definition is null then
    raise exception 'vip_invoice_item_type_constraint_missing';
  end if;

  -- Evita sobrescrever mudanças paralelas nas regras financeiras.
  if previous_definition <> 'CHECK ((item_type = ANY (ARRAY[''camera_subscription''::text, ''camera_upgrade''::text, ''assistant_package''::text, ''addon''::text, ''adjustment''::text])))' then
    raise exception 'vip_invoice_item_type_constraint_drift';
  end if;

  alter table public.billing_invoice_items
    drop constraint billing_invoice_items_item_type_check;

  alter table public.billing_invoice_items
    add constraint billing_invoice_items_item_type_check
    check (
      item_type = any (array[
        'camera_subscription'::text,
        'camera_upgrade'::text,
        'assistant_package'::text,
        'addon'::text,
        'adjustment'::text,
        'vip_contract_base'::text,
        'vip_contract_excess'::text
      ])
    ) not valid;

  alter table public.billing_invoice_items
    validate constraint billing_invoice_items_item_type_check;
end;
$$;
