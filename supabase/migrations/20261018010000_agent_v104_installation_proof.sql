-- MonitorIA Agent 1.0.4 — isolamento de identidade e nonce.
-- Arquivo SOMENTE versionado nesta PR; NÃO aplicado em produção.
-- Instalações 1.0.3 continuam sem chave cadastrada até migração explícita.
BEGIN;

CREATE TABLE IF NOT EXISTS public.agent_installation_keys (
  agent_id uuid PRIMARY KEY REFERENCES public.agents(id) ON DELETE CASCADE,
  key_id text NOT NULL UNIQUE CHECK (key_id ~ '^[a-f0-9]{64}$'),
  public_key_pem text NOT NULL CHECK (
    length(public_key_pem) BETWEEN 80 AND 1024 AND
    public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.agent_installation_nonces (
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,86}$'),
  timestamp_ms bigint NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, nonce)
);
CREATE INDEX IF NOT EXISTS agent_installation_nonces_accepted_idx
  ON public.agent_installation_nonces(accepted_at);

ALTER TABLE public.agent_installation_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_installation_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_installation_keys FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.agent_installation_nonces FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_installation_keys TO service_role;
GRANT SELECT, INSERT, DELETE ON public.agent_installation_nonces TO service_role;

COMMENT ON TABLE public.agent_installation_keys IS
  'Servidor controla identidade PoP v1.0.4. Existência da linha exige assinatura em TODAS as chamadas de Agent autenticadas. Nunca cadastrar por metadata auto declarada.';
COMMENT ON TABLE public.agent_installation_nonces IS
  'Nonces de prova de posse; conflito da chave primaria rejeita replay de forma atomica. Limpeza programada deve remover nonces com accepted_at anterior a 24h.';

COMMIT;
