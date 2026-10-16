# Avisos — backend durável, entregas OFF

> Registro da entrega `8f1cbc4`. O contrato integrado e os hashes atuais estão em [INTEGRATED-GATEWAY-CONTRACT-OFF.md](INTEGRATED-GATEWAY-CONTRACT-OFF.md).
Entrada: PR #33, `ae90d183bc86542db2f57ce8286f4795ff056a5f`. Complementa a auditoria financeira anterior. PR #64 do minhAi preservada em `40d42262deb5df170e1056ac3a6513367f639978`.

## Implementado

- Push transacional: prepare/confirm/read/revoke, organização/usuário/membership/MFA, origem/App ID fixos, cookie host-only HttpOnly/Secure, geração/CAS, consentimento de até 30 dias, sessão Auth durável. `persisted:true` somente após RPC/commit bem-sucedido; falha de rede/commit não vira confirmação. Repetir prepare preserva lease saudável sem renovar consentimento. Reload/confirm não reativam inscrição revogada/expirada nem mostram prompt automático.
- GET exige também gate do banco antes de anunciar ready. Logout tenta revogação server-side com prazo, sem depender da OneSignal e sem bloquear signout. DELETE exige geração; fallback de sessão só vale no logout sem geração. Sessão removida/expirada, saída da organização, exclusão da conta ou política MFA não atendida retiram elegibilidade. Limpeza local/falha de rede não equivalem a recibo de revogação.
- Organização ativa explícita, persistida por sessão e validada no servidor. Uma membership é inequívoca; várias exigem escolha. Header explícito também precisa de membership atual. Não usa metadata/primeiro vínculo como autorização. A escolha invalida leases anteriores da sessão em outra organização. O seletor ocupa somente a área de impedimento multi-org já existente; tema/layout normal aprovado preservados.
- Opt-in próprio dos destinatários de regras, sem escrita direta do browser nas tabelas de dispositivos, consents pagos, recipients ou outbox. Opt-in da regra não substitui prova de telefone e consentimento do canal pago.
- Scanner limitado usa exclusivamente `intelligent_alerts`, `operational_alerts` e `AVISO_KINDS`. Sem nova IA. Revalida fonte/câmera/org/código, destinatário, regra/revisão, consentimento, geração, sessão/MFA e evidências retidas/não apagadas. Não envia texto livre/imagens dos clientes aos provedores.
- Outbox usa o recibo existente, sem segunda carteira. Dedup permanente independe de canal e sobrevive à exclusão de regra/usuário. Claim exclusivo, permit de uso único e recuperação de crash; regra editada, contexto revogado e evidência inválida impedem envio.
- Cooldown preserva a regra canônica: **regra inteira**, não por destinatário. Limites diários somam todos os destinatários/canais; não se presume broadcast irrestrito. Atualizar uma ocorrência já registrada não autoriza reenvio histórico.
- Caps global diário, diário/mensal por organização e diário/mensal por regra. Pending/sending/manual_review ocupam orçamento. Reduções são revalidadas em claim/permit. Reservas pendentes atravessam viradas de período; aceitos contam pelo início do envio. Lock global serializa transações curtas de orçamento/claim/reconciliação; HTTP acontece fora da transação.
- SMS/WhatsApp usam exclusivamente os helpers/carteira corrigidos da Pesquisa IA: reserva+hold atômicos, um consumo na aceitação, liberação só na rejeição definitiva comprovada. ACK desconhecido retém capacidade em manual_review. ACK tardio liquida uma vez o fundo original, preservando financial_hold_at e vencimentos. Cancelamento sem envio verifica atomicamente que nenhum permit começou; response perdido nunca autoriza estorno presumido.
- Recibo `/avisos/e/[id]` exige destinatário autenticado, organização, sessão/MFA e retenção. Não busca imagens com admin nem expõe evidências públicas. Páginas de acontecimentos e Storage mantêm os controles existentes; aviso operacional pode não ter imagem.
- Runner limitado e adapters preparados, **sem cron, rota de execução ou caller de produção**. OneSignal usa app/origem exatos e chave idempotente estável. Gateway usa o contrato HMAC/bytes da PR #64, catálogo fixo e corpo abaixo de 2.500 bytes. Adapters ficam OFF sem aprovação. Nenhum segredo no cliente/logs.

## Limites dos provedores

Gateway atual retorna somente `503 channel_disabled` / `409 provider_dispatch_not_approved`, recusas sem envio. Não foi inventado contrato de sucesso: um 2xx futuro não contratado é UNKNOWN e não consome crédito. Ativação paga exige antirreplay atômico, revalidação independente de consentimento/tenant, ACK verificável e consulta/reconciliação do provedor; adaptar o consumidor conjuntamente quando esse contrato existir. Nenhuma alteração feita no minhAi.

OneSignal REST verifica consistência alias/subscription, não prova criptograficamente posse do navegador. Web v16 não tem a Identity Verification JWT do SDK nativo. Exigir QA HTTPS e aprovação do modelo de vínculo antes da inscrição. Uma entrega escolhe um dispositivo válido por destinatário, sem broadcast entre todos os dispositivos.

Revogação/alteração depois do permit não cancela HTTP já em voo. Bloquear novos permits e reconciliar resultado/hold sem retry ou estorno presumido. Aceitação externa seguida de falha de commit permanece incerta até reconciliação.

## Migrations pendentes

| Arquivo | SHA256 |
|---|---|
| `20261015163000_avisos_phase2_rules_delivery_off.sql` — **intacto nesta rodada** | `f3efd44da1cd4d676db02db7fed6e066cca2584b765673cad8d8ac8631667218` |
| `20261015232500_avisos_durable_backend_off.sql` — infraestrutura OFF | `076d5256e5f4c7eafcefa1214a3fe2056c58d39a1d6637f064bbe809c168ac15` |
| `20261015232501_avisos_active_rules_operational_gate.sql` — **futura e bloqueada** | `75e5b36d2046ab098e9e36ca4202602355ae8b655d58aba9fe54e57d0f6152c3` |

CLI oficial usado com `--help` e `migration new`. Nenhuma migration histórica editada/aplicada. Runtime enrollment/delivery/paid=false, cap global=0, regras continuam draft/paused. A migration futura aborta sem aprovação operacional; mesmo aprovada não ativa regra/runtime/cron. **Não usar db push indiscriminado**: excluir a migration futura do bundle OFF. Instalação futura deve selecionar arquivos autorizados e usar conexão/transação únicas com timeouts aferidos. O GUC de aprovação evita instalação acidental; não é barreira contra administrador do banco.

## Validação e fidelidade

- `npm run check`: PASS. `npm test`: **772/772**. Build padrão Next/Turbopack: PASS, com placeholders públicos CI locais; sem alterar configuração/segredos de produção.
- PG **17.6** por digest, sem rede/portas e somente dados sintéticos: **43 segurança + 13 financeiros + 37 backend**, além da comparação comercial diferencial, drift e rollback. Baseline reproduz exatamente os dois defeitos financeiros antigos. Migration completa sem patches, aplicação/repetição, rollback DDL e histórico preservado. Migration ativa recusa instalação padrão e é exercitada apenas sob aprovação sintética local.
- Casos novos: persistência/reload/revogação, CAS/abas/contas, dispositivo compartilhado e subscription revogada com histórico, memberships, exclusão de usuários, sessão/MFA, org/recipiente, evidências apagadas/expiradas, fonte operacional, dedup concorrente, um crédito, ACK tardio/pacote vencido, rollback, crash antes/depois do permit, caps/cooldown e acesso ao recibo.
- Transportes testados com fetch substituído: **zero chamadas reais**; OFF sem rede, Standard/VIP, catálogo, chave estável, HMAC, 503/409, malformed ACK/5xx/timeout, falhas de persistência/reconciliação e nenhum retry.
- Revisão independente somente leitura favorável ao merge OFF após correções de evidências apagadas, budgets, CAS, MFA, FK/histórico e cancelamento sem falso estorno, condicionada aos checks do SHA final.
- `git diff --check`: PASS. Agent 1.0.3, PWA/TWA raiz, onboarding, suporte, Pesquisa IA, pagamentos, dependências e workflows preservados. Sem merge, produção, env, disparo, débito real ou deploy manual.

Harness usa o subconjunto schema-only sanitizado documentado em `tests/avisos-postgres/SCHEMA-SUBSET.md`, com helpers reais. `backend-dependencies.sql` é extensão **sintética explícita**, apenas das colunas usadas de auth.sessions/events. Não representa todas as constraints, FKs ou triggers dessas tabelas. Consulta de metadados somente leitura confirmou PG17.6, colunas usadas de sessões/eventos, REFERENCES em auth.sessions e CREATE em private para postgres. Avisos/outbox continuam ausentes em produção.

**Não declarar paridade integral**: faltam snapshot consistente completo, dependências/roles/extensões/plataforma completas, GoTrue/Storage/OneSignal real, backup/restore e QA HTTPS autenticado. Não há medição de desempenho representativa de produção.

## Pareceres e critérios de ativação

1. **Merge OFF:** favorável condicionado à revisão/checks/Preview do SHA final e ausência de automação aplicando migrations. PR Draft, sem merge nesta tarefa.
2. **Migration:** aprovada nos cenários PG17.6 descritos; instalação ainda exige clone fiel, aplicação/restore, backup/operador/Storage, locks/janela, hashes e executor aprovados. Migration ativa fora do bundle OFF.
3. **Configuração:** draft/paused preservados; QA autenticado owner/admin/viewer, MFA e multi-org Standard/VIP após instalação de homologação. Nenhuma regra antiga ativada automaticamente.
4. **Push:** prova de vínculo/ownership, consentimento, sessão, reload/abas/Android, conta/org e revogação HTTPS reais; credenciais por app e autorização de inscrição. Código/banco continuam OFF.
5. **SMS/WhatsApp:** antirreplay e contrato de ACK/reconciliação do gateway, consentimento/telefone verificados, orçamento, proteção contra retry e teste real separadamente autorizado. Sem chamadas Meta/APIBrasil.
6. **Créditos:** executor local passa as regressões da carteira existente. Cobrança real exige homologação integrada dos provedores, vencimentos/ledger, operador e alarmes de holds sem payload pessoal em logs.
7. **Sequência:** autorização específica → bundle OFF → QA → aprovação separada da migration ativa → orçamento/canário → liberação explícita dos gates de código/banco/inscrição/transportes → agendamento protegido e limitado. Nenhum cron criado agora.
8. **Rollback:** bloquear novos permits/inscrições/runner/transportes e pausar regras; continuar reconciliação comprovada dos holds existentes. Não apagar receipts/ledger, liberar UNKNOWN por TTL ou restaurar backup financeiro como substituto da reconciliação de envios externos.
