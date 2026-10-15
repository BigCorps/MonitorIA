# Avisos — Fase 2: regras, histórico e integração segura (DESATIVADA)

## Gates
Este PR **não ativa envio nem inscrição**, não adiciona cron, não chama minhAi/Meta/APIBrasil/OneSignal para disparar notificações, nem altera o Agent 1.0.3. A migration está versionada para homologação **sem execução**. Formulários de regras começam desativados até schema + autorização explícita. A tabela `aviso_rules` aceita somente `draft` ou `paused`; nenhuma regra dispara por acidente após migração.

## Fontes de verdade
O MonitorIA já calcula `intelligent_alerts` e `operational_alerts`. Os códigos que podem ser usados em regras estão enumerados no schema e na UI, sem inferir eventos via IA extra. O futuro matcher deve validar organização, câmera, horário, janela de supressão, limites diários/mensais e evidência antes de gerar um registro idempotente em `aviso_dispatches`.

## Canais
Uma regra = exatamente `push`, `sms` ou `whatsapp`. Push não debita crédito. SMS ou WhatsApp demandam um crédito **por mensagem aceita** e consentimento/destinatário verificados; não existe envio múltiplo num mesmo disparo. Usar `reserve_assistant_interaction` → `complete_assistant_interaction` / `release_assistant_interaction` com request_key único por tentativa confirmada, após gates de billing e do provedor. Não marcar `accepted` baseado em timeout.

O saldo e o Pix são os sistemas `getAssistantCreditsWorkspace` e `/dashboard/assistant-credits`, não uma carteira paralela. Uma tela mostra créditos reais; nenhuma compra fictícia.

## Privacidade
Push binding projetada para `user_id + organization_id + app_id + origin + device_id + subscription_id`, sem segredo de endpoint e com RLS só leitura. A rota de inscrição existente permanece OFF; nenhuma gravação ou revogação backend foi implementada automaticamente. Precisa de política de autorização de dispositivo, prova de posse, seleção de organização ativa e revogação durável antes de disparos.

Mensagens externas serão enviadas **pelo minhAi**, em endpoint interno com HMAC/nonce/replay, allowlist do template Meta `monitoria_aviso_operacional_v1` e checagem de remetente aprovado. Template aprovado Utility, botão dinâmico `https://monitoria.cam/avisos/e/{{1}}`, apenas recibo opaco (nunca Storage URL). A rota de evidência atual é fail-closed 404 e requer implementação de RBAC, retenção e autenticação antes do envio.

## Testes antes de ativar
Migração idempotente em ambiente seguro, RLS membro/admin, org A/B, MFA, câmera de outra org, tentativa de escrever dispatch/push binding pelo cliente, regras em draft, títulos maliciosos, rate-limit, saldo zero, esgotamento de limite, concorrência, falhas ACK, 429, 5xx, consentimento, opt-out e notificações reais controladas por canal com autorização posterior.

## Ativação
Etapa 2A: schema aprovado + configuração de regras em ambiente controlado. Etapa 2B: vínculo durável, destinatários verificados, fila e worker (separado). Etapa 2C: teste externo controlado. Etapa 2D: habilitação gradual. Não remover gates por conveniência.

## Auditoria de schema (15/10)
- `aviso_dispatches.rule_ref_id` conserva a identidade da regra e a unicidade quando `rule_id` vira NULL após exclusão. Não se usa o `rule_id` nulo como única chave de idempotência.
- O trigger server-only `validate_aviso_dispatch_tenant` compara a organização do evento e da regra, a associação do destinatário e a organização da reserva financeira. Identificadores imutáveis impedem reassociar um recibo após gravado. A associação e o consentimento **precisam ser revalidados no momento do envio**, pois podem mudar depois do enqueue.
- `aviso_recipient_consents` guarda consentimento verificável de SMS/WhatsApp e telefone validado, sem política pública de leitura/gravação. Não preencher automaticamente a partir de perfis ou números da Meta.
- A tabela de filas continua sem INSERT público, sem worker, sem cron e com status de regra apenas `draft`/`paused`. A falta de migração ou flags não é sucesso de envio.
- Um gate futuro deverá adicionar `active` somente após consentimento, vínculo durável do Push, rate limiting e reserva/estorno transacional; **não** alterar agora o status.

## Deterministic eligibility gate (dry-run only)
`src/avisos/delivery-eligibility.ts` is a **pure function**, not a worker. It requires a deliberately active rule plus an explicit global delivery gate, same tenant/camera/event source, event more recent than the rule, recipient membership, consent or verified device, authorized evidence, approved sender, cooldown and daily caps, commercial enforcement, per-rule monthly and organization budget. Missing data fails closed. Its `eligible` result is **not** permission to dispatch: the future queue claim must atomically re-check limits and reserve credits under DB locks and verify consent/evidence at send time. A failed/unknown acknowledgment never authorizes a replay. Code has no cron, provider calls or credit mutation.

## Organization-wide budget
The phase 2 migration adds `aviso_organization_limits` with a default **zero** paid-credit budget. Each organization's owner/admin can set both a monthly credits cap and daily outbound cap after the rule configuration gate is separately enabled. The future transactional reservation must enforce **all three limits atomically** (available assistant balance, rule monthly cap, organization monthly/day caps), including pending/in-flight requests and simultaneous workers. A browser-updated setting is not authorization to send, and flags still remain OFF. Push remains zero-cost.
