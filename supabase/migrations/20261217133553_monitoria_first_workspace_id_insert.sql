-- A primeira empresa tem UUIDv5 determinístico desde o lançamento de Indicações.
-- Permitir apenas a coluna id necessária, conservando o escopo por proprietário.
-- UUIDv4 continua permitido para a criação tradicional de empresas. UUIDv5 de
-- outro usuário não pode ser reservado por um cliente autenticado.
ALTER POLICY organizations_insert_self ON public.organizations
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND (
      id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR id = extensions.uuid_generate_v5(
        '6ba7b811-9dad-11d1-80b4-00c04fd430c8'::uuid,
        'https://monitoria.cam/onboarding/first-workspace/v1/' || (SELECT auth.uid())::text
      )
    )
  );
GRANT INSERT (id) ON TABLE public.organizations TO authenticated;
