# Avisos — contrato futuro da associação durável

Proposta para revisão; nenhuma migration foi criada/aplicada e nenhum registro autoriza envio hoje.

## Identidade e estados

Associação identificada por UUID interno: organization_id, user_id, membership_id ou FK composta equivalente, app_id, origin, device_id aleatório por instalação/origem, subscription_id, alias opaco, consent_version, consented_at, last_validated_at, expires_at, revoked_at, revocation_reason, created_at, updated_at, generation. Não guardar endpoint/token Push bruto, e-mail, textos, imagens, câmera, credenciais nem payloads do provedor em auditoria.

Separar estado de consentimento (pending/consented/revoked/expired) de permissão do navegador e estado da assinatura (unverified/active/inactive/revocation_pending). Permissão granted e GET de consistência do provedor não provam posse. Revogação local sem comunicação confirma apenas limpeza local: backend permanece revocation_pending até recibo do executor autorizado.

App/origem são uma allowlist fixa: Standard https://monitoria.cam / 1cb0d906-83af-45b4-9763-38e4cc01cf4e; VIP https://vip.monitoria.cam / 6857c8d2-8ed4-407c-962c-5ed295cebddd. Domínio e App ID não são inferidos do plano. device_id/alias não são bearer de autorização.

## Restrições e autorização

- FK composta user_id+organization_id deve apontar membership válida; FK organization_id em todas as referências a fila/recibo. Membership removida invalida associação e futuros despachos.
- Unicidade por app_id+origin+subscription_id para associação ativa: uma assinatura compartilhada não fica simultaneamente autorizada para duas organizações/contas. Troca exige revogação/transação com generation; não mover ownership por upsert cliente.
- Idempotência por app_id+origin+device_id+organization_id+user_id; geração monotônica para ignorar confirmações/revogações antigas. Não reutilizar idempotency key para outro proprietário.
- Organization ativa deve ser explicitamente escolhida e session-bound quando houver múltiplas memberships. Cabeçalho, corpo, localStorage e user_metadata são seleção não confiável; validar membership atual pelo usuário autenticado e RLS em cada operação.
- RLS habilitada para leitura exclusivamente do próprio usuário e organização autorizada. Cliente não pode marcar active/verified, trocar proprietário/app/origem nem restaurar revoked. Escritas sensíveis apenas por RPC transacional auditada com Auth/MFA e contexto fresco; preferir SECURITY INVOKER. Se SECURITY DEFINER for inevitável: search_path fixo, grants mínimos, validação interna de auth.uid/membership/MFA, sem SQL dinâmico nem confiança em parâmetros de organização.
- Antes de migrar, validar tipos/FKs reais, políticas, privilégios e histórico; nunca alterar migrations aplicadas.

## Prova e revogação

Web v16 não oferece JWT Identity Verification; o alias HMAC + GET server-side fornece consistência, não prova de posse. Antes de construir dispatcher, escolher e testar mecanismo verificável de associação do dispositivo/usuário sem exposição de dados, ou aceitar formalmente o risco com entrega de conteúdo estritamente genérico e autorização obrigatória em toda evidência. Nunca tratar o recibo atual persisted:false como cadastro definitivo.

Consentimento versionado e explícito deve ter auditoria append-only mínima (association_id, actor, org, ação, versão, geração, timestamp), prazo de retenção e expurgo definidos. Logout/troca de contexto/revogação bloqueiam imediatamente a associação server-side antes de fila/provedor, com retries idempotentes para revogação remota. Falha offline exibe pendência; não declara sucesso server-side. Outras abas/dispositivos não são revogados indiscriminadamente; dispositivos compartilhados devem invalidar a geração anterior.

## Dispatcher futuro

Cada reserva/despacho revalida association active, consent not expired, generation, membership, elegibilidade, MFA conforme política e organização da fila/evidência. Confirmar origem/app e Subscription ID; nunca selecionar por alias sem associação autorizada. Claim transacional + idempotency key impede duplicação; revogação concorrente vence despacho não concluído. Conteúdo genérico sem evidências; /avisos/e/[id] autentica novamente e aplica RLS/retention/Storage privado.

Canal exclusivo push|sms|whatsapp; canais pagos exigem reserva/débito/refund transacionais de créditos, limites, outbox e auditoria. Nenhum canal real está habilitado nesta PR. Testar concorrência, replay, duas organizações, múltiplas abas, sessão expirada, rollback e falhas de provedor antes de qualquer autorização operacional.
