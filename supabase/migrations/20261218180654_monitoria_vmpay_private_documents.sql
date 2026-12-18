-- Originals authorized by BigCorps; payloads are loaded separately and never committed.
CREATE TABLE public.monitoria_vmpay_documents (
  filename text PRIMARY KEY CHECK (filename IN ('cartao-cnpj-bigcorps.pdf','contrato-social-bigcorps.pdf')),
  payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 5 AND 1048576 AND substring(payload FROM 1 FOR 5) = decode('255044462d','hex')),
  sha256 text NOT NULL CHECK (sha256 = encode(pg_catalog.sha256(payload),'hex'))
);
ALTER TABLE public.monitoria_vmpay_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoria_vmpay_documents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.monitoria_vmpay_documents TO service_role;

-- Separate from paid media kit: the owner authorized authenticated customers,
-- including trials. Membership is checked in the same statement as the read.
CREATE FUNCTION public.monitoria_vmpay_document_download(p_user uuid,p_org uuid,p_filename text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT encode(d.payload,'base64')
  FROM public.monitoria_vmpay_documents d
  WHERE d.filename = p_filename
    AND EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.user_id = p_user AND m.organization_id = p_org
    )
$$;
REVOKE ALL ON FUNCTION public.monitoria_vmpay_document_download(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitoria_vmpay_document_download(uuid,uuid,text) TO service_role;
