-- Fase 2E, passo 3/4: une o gate de escopo oficial ao orçamento existente.
-- Não altera o orçamento, os limites, o contrato legado ou as tabelas.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION public.pdv_legal_try_reserve_scoped_read_slot(
  p_organization_id uuid,
  p_branch_code text,
  p_expected_updated_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  -- A configuração habilitada e a revisão exata são obrigatórias em TODA
  -- tentativa, inclusive retentativas após colisão com outra filial.
  -- A trava é apenas durante a transação curta do RPC; nenhum HTTP externo
  -- ocorre dentro dela. Impede alteração/revogação entre gate e reserva.
  PERFORM 1
    FROM public.pdv_legal_official_branches b
    WHERE b.organization_id = p_organization_id
      AND b.branch_code = p_branch_code
      AND b.status = 'enabled'
      AND b.updated_at = p_expected_updated_at
    FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'lease_lost';
  END IF;

  -- Reutiliza a autorização da conexão, a serialização FOR UPDATE por
  -- organização e o clock de banco do RPC já homologado.
  IF public.pdv_legal_try_reserve_read_slot(p_organization_id) IS TRUE THEN
    RETURN 'reserved';
  END IF;
  RETURN 'rate_limited';
END;
$function$;

REVOKE ALL ON FUNCTION public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)
  TO service_role;
