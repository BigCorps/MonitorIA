# Avisos Fase 2 — correções estruturais, entregas OFF

> Relatório histórico da rodada no SHA 376c0b6. Os contratos financeiros e o hash abaixo foram sucedidos por [FINANCIAL-PG176-CORRECTIONS.md](FINANCIAL-PG176-CORRECTIONS.md); não usar este hash antigo para instalação.

## Escopo e invariantes

Esta rodada corrige a migration **ainda não aplicada** `20261015163000_avisos_phase2_rules_delivery_off.sql`. Não altera migrations históricas nem o Agent, pagamentos existentes, Pesquisa IA, onboarding, suporte ou PWA. Não cria worker, reserva de saldo, carteira ou integração de envio. Regras continuam somente `draft`/`paused`; a configuração e inscrição dependem dos gates existentes, e entrega permanece desabilitada no código.

- Exclusão de usuário usa `SET NULL` no vínculo atual e mantém `recipient_ref_id` imutável, deduplicação e crédito. A referência histórica é o UUID pseudônimo original, **não anonimização**. Não se copia telefone, email ou nome para o recibo. Contatos/consentimentos operacionais são eliminados com a conta. Retenção legal e eventual anonimização definitiva dos recibos exigem política específica; não se permite apagar ou desligar o crédito do histórico para reutilizá-lo. Exclusão de organização com histórico é restrita.
- `rule_id` não pode mudar nem ser apagado manualmente: somente a exclusão real da regra pode desligar o vínculo, mantendo `rule_ref_id`. Autoria também só admite NULL quando o usuário original deixou de existir. Sem ampliação de câmera específica para todas as câmeras.
- Associação financeira única e imutável, com organização e request key vinculadas ao dispatch. Validação trava a linha do ledger. Aceite/entrega pagos exigem crédito `completed`, não apenas reservado. `refunded` significa liberação de reserva (`released`), não um novo reembolso monetário de crédito já consumido.
- Guard do ledger afeta somente créditos vinculados a Avisos; não altera helpers comerciais antigos. Reserva em `sending`/`manual_review` não é expirada automaticamente (UPDATE suprimido; precisa reconciliação futura). Créditos completed/released não podem ser reescritos ou ressuscitados. O guard não trava o dispatch, evitando ordem inversa de locks.
- Identidade, câmera, organização, tipo e código da fonte são verificados no banco. Cadastro de consentimento exige membership real; registros são backend-only. Revogação isolada permanece possível após saída do membro; reativação exige membership.
- Limite diário/cooldown agrega destinatários **e canais anteriores** da regra. Deduplicação SQL e avaliador não permitem reenviar o mesmo acontecimento ao mesmo destinatário por edição de canal.
- Lista de ocorrências usa `last_observed_at`, também nos alertas operacionais, conforme contrato existente em `src/lib/operations-data.ts`. Um alerta antigo com ocorrência recente aparece; `updated_at` administrativo não vira ocorrência nova. Isso não altera o gate de frescor de 15 minutos ou autoriza replay histórico.

SHA-256 da migration corrigida: `9258b1c300f65d76cf7b70bd30e37a958ce9ed0fd6e6f0d0312644239133e393`.

## Reprodução local

`bash tests/avisos-postgres/run.sh`

Requer Docker e Python 3. Cria PostgreSQL **17.11**, imagem fixada por digest, rede `none`, sem portas e sem DSN remoto. Executa o arquivo completo sem substituições: primeiro rollback integral de DDL, aplicação, repetição, cenários funcionais e nova repetição com histórico populado. O fixture sintético usa tabelas dependentes mínimas, membership/MFA/RLS reais adaptados e funções auth/JWT sintéticas; **não é replay integral do schema de produção, teste de GoTrue nem homologação HTTPS**. Não acessa clientes, segredos ou serviços de envio.

A suíte cobre 43 cenários: RLS, MFA, tenants, câmeras, autoria, exclusão de usuários/regras, histórico, fontes, dedup concorrente, crédito único, estorno, liberação/aceite, barreira sending/release, consentimento e rollback. O CI web executa a mesma suíte nativa; não há build de Agent.

## Pareceres e limites operacionais

1. **Merge com tudo OFF:** estruturas preparadas para revisão, condicionado aos checks/Preview do SHA final; não implica autorização de instalação.
2. **Migration futura:** funcionalmente testada em PG17 sintético. Antes de aplicar: conferir hash aprovado, schema/roles/privileges reais, backup/restauração e janela de lock; uma conexão, transação única, lock_timeout e rollback. Nunca aplicar uma revisão anterior desta migration.
3. **Configuração:** draft/paused segura; configuração ativa exige instalação separadamente aprovada e QA autenticado Standard/VIP, owner/admin, MFA e organização inequívoca. Configurar não envia.
4. **Push:** falta associação/revogação durável efetiva, validação de identidade e consentimento, ciclo multiaba/logout e QA HTTPS OneSignal. Inscrição continua OFF.
5. **SMS/WhatsApp:** falta worker/claim transacional, revalidação server-side de membership/consentimento/destinatário/evidência, antirreplay atômico no gateway e reconciliação de ACK desconhecido. Template ativo não é consentimento nem autorização de envio.
6. **Cobrança:** falta executor atômico de limites globais/individuais e saldo existente, reserva/complete/release/estorno auditáveis com idempotência e testes de falhas. O avaliador puro não garante atomicidade e nenhum caminho de débito foi habilitado.

Houve revisão independente somente leitura; compilação e testes locais não substituem homologação funcional e autorização operacional.

## Resultado desta rodada

- PostgreSQL 17.11 nativo: **43/43**; rollback completo, duas aplicações e repetição com digest de histórico idêntico.
- `npm run check`: PASS. Suíte geral: **755/755**; suíte Avisos final: **70/70**.
- Build web padrão Turbopack: PASS com os placeholders públicos de CI já usados pelo workflow (sem credenciais reais). A primeira tentativa com dependências externas vinculadas falhou por restrição do Turbopack; a alternativa webpack encontrou seletor CSS pré-existente incompatível; build padrão com cópia local das mesmas dependências passou, sem mudar CSS/configuração.
- Revisão independente: favorável ao escopo OFF, condicionada aos checks do SHA final.

| Defeito auditado | Regressão funcional |
| --- | --- |
| Exclusão de destinatário apagava recibo/crédito | 25, 32, 36: histórico e referência financeira preservados; reutilização negada |
| Reatribuição/desligamento manual da regra | 15, 21, 30: FK delete legítima permitida, reatribuição e NULL manual negados |
| `accepted:released` e estorno bloqueado | 27, 28, 34, 35, 39–41: liberação legítima/refunded permitidos, aceite exige completed, corrida não produz par inválido |
| Autoria apagada manualmente | 6, 25, 29: mudança manual negada; FK de exclusão permitida |
| Troca de canal reiniciava limite/dedup | teste de avaliador diário/cooldown e SQL 43: consumo anterior preservado e duplicata negada |
| Fonte não conferia código/câmera | 10–12, 20, 38: tenant, destinatário e fonte incompatíveis negados |
| Consentimento fora de organização / revogação após saída | 22, 33, 42: registro indevido negado, limpeza e revogação legítimas permitidas |

A listagem recente é somente leitura e usa a coluna de ocorrência do contrato canônico. Não foi realizado teste funcional com dados de clientes nem envio para comprovar essa UI; QA autenticado permanece necessário antes de publicação funcional.
