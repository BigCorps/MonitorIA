-- Private original PDFs, intentionally not in the public repository or public buckets.
-- Load the audited originals separately using an administrative connection.
CREATE TABLE public.monitoria_media_assets (
  filename text PRIMARY KEY CHECK (filename ~ '^MonitorIA_(Estoque|KitCompleto|Monitoramento|PrevencaoFurtos|Vendas)_(A3|A4)_(Claro|Escuro)[.]pdf$'),
  payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 5 AND 1048576 AND substring(payload FROM 1 FOR 5) = decode('255044462d','hex')),
  sha256 text NOT NULL CHECK (sha256 = encode(pg_catalog.sha256(payload),'hex'))
);
ALTER TABLE public.monitoria_media_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_media_assets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.monitoria_media_assets TO service_role;

-- Paid, current service belongs to the selected organization, not the browser.
-- A running trial, active camera without paid proof or complimentary invoice is insufficient.
CREATE FUNCTION public.monitoria_media_access(p_user uuid, p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members m WHERE m.user_id = p_user AND m.organization_id = p_org
  ) AND (
    EXISTS (
      SELECT 1 FROM public.camera_subscriptions c
      JOIN public.billing_invoice_items it ON it.organization_id = c.organization_id AND it.camera_id = c.camera_id
      JOIN public.billing_invoices i ON i.id = it.invoice_id AND i.organization_id = it.organization_id
      WHERE c.organization_id = p_org
        AND c.status IN ('active','change_scheduled','cancel_at_period_end')
        AND c.current_period_start <= now() AND c.current_period_end > now()
        AND it.item_type = 'camera_subscription' AND it.total_amount_cents > 0 AND it.quantity > 0
        AND i.status = 'paid' AND i.paid_at <= now() AND i.total_cents > 0
        AND coalesce(i.metadata->>'complimentary','false') <> 'true'
        AND coalesce(it.service_start,i.service_period_start) <= now()
        AND coalesce(it.service_end,i.service_period_end) > now()
    )
    OR EXISTS (
      SELECT 1 FROM public.vip_contracts v
      JOIN public.billing_invoices i ON i.id = v.invoice_id AND i.organization_id = v.organization_id
      WHERE v.organization_id = p_org AND v.status = 'active'
        AND v.activated_at <= now() AND v.paid_at <= now()
        AND v.base_period_start <= now() AND v.base_period_end > now()
        AND v.base_amount_cents > 0
        AND i.status = 'paid' AND i.paid_at <= now() AND i.total_cents > 0
        AND coalesce(i.metadata->>'complimentary','false') <> 'true'
    )
  );
$$;
REVOKE ALL ON FUNCTION public.monitoria_media_access(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_media_access(uuid,uuid) TO service_role;

-- Recheck the membership and payment in the very same statement as the read.
-- NULL never exposes whether an inaccessible asset exists.
CREATE FUNCTION public.monitoria_media_download(p_user uuid,p_org uuid,p_filename text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT encode(a.payload,'base64')
  FROM public.monitoria_media_assets a
  WHERE a.filename = p_filename AND public.monitoria_media_access(p_user,p_org)
$$;
REVOKE ALL ON FUNCTION public.monitoria_media_download(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_media_download(uuid,uuid,text) TO service_role;
