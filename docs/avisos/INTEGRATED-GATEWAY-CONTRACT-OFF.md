# Contrato integrado MonitorIA ↔ minhAi — OFF

Entradas confirmadas por fetch: MonitorIA PR #33 `8f1cbc4887911de19330909e5c59ddae6ad31490`; minhAi PR #64 `cf9ddbfc9e61472ed67d850aca45d15646d333f9`. A e B trabalharam em worktrees/branches separados. Este documento atualiza o contrato/hash da migration backend ainda não instalada, sem reescrever migrations aplicadas.

## Payload canônico

`monitoria.aviso.v1` é estrito: messageId, organizationId, ruleId, evidenceReceiptId, channel, phoneE164, alertCode, cameraId, lastObservedAt e consentReference. Sem title/cameraName/texto arbitrário. O catálogo fixo é comparado automaticamente com AVISO_KINDS; título persistido livre não é enviado. A câmera é validada por ID/fonte/org; apresentação canônica `Câmera monitorada` ou `Operação geral`, sem seu nome real no provedor. Ambas as fontes usam last_observed_at, preservando frescor de 15 minutos e início posterior à criação da regra.

Fixtures byte a byte iguais: MonitorIA `test/fixtures/monitoria-avisos-v1.json`, minhAi `tests/fixtures/monitoria-avisos-v1.json`; SHA256 `2c392e5d13a410837d0c504d9d0c48a237381902a57ac3dd8b9be779819bbbce`. São somente IDs/telefone sintéticos. Os contratos HMAC usam domínios distintos:

- Request: `monitoria-request-v1\nPOST\n/api/internal/monitoria-avisos\n` + timestamp + messageId + bytes originais, com separadores newline.
- Query: mesmo formato no domínio `monitoria-query-v1`, caminho `/api/internal/monitoria-avisos/result`.
- Resultado: `monitoria-result-v1\n` + timestamp + messageId + bytes originais, com separadores newline.

Assinaturas expiram em cinco minutos; isso não expira o recibo ou autoriza reenviar. Nova consulta pode obter assinatura atual de resultado antigo. Chave privada somente no backend, nunca em fixture, browser ou logs.

## Envio único e prova durável

1. Claim/hold/permit anteriores continuam obrigatórios. MonitorIA persiste identidade e SHA256 dos bytes antes do POST. SQL verifica payload contra recibo, regra, fonte/câmera/tempo e consentimento reais; qualquer campo extra ou destino diferente falha.
2. Um CAS entrega o único permit de POST e grava posted_at antes do efeito externo. Os bytes com telefone são apagados dessa tabela ao entregar o permit; só digest/identidade ficam para consulta. Exclusão da conta também elimina bytes ainda pendentes; o runner de consulta expurga prepares abandonados após 15 minutos. Consentimento/destinatário histórico mantêm a política de retenção já documentada.
3. Repetições, reinício ou resposta perdida nunca ganham outro POST. O gateway usa messageId + tenant + digest para claim durável exclusivo e sem reclaim por TTL.
4. Antes do provedor, o gateway valida seus registros reais e chama obrigatoriamente o RPC service-only MonitorIA `aviso_gateway_authorize(messageId, organizationId, digest)`. Ele revalida o lease privado, fonte/status, snapshot/revisões, evidências retidas/não apagadas, câmera, destinatário/opt-in e consentimento. Ausência/erro falha restritivamente. Mudança antes da última checagem bloqueia o envio; mudança depois de HTTP em voo não pode cancelá-lo.
5. Hold válido é o estabelecido antes do vencimento original. TTL posterior expirado não invalida liquidação da mesma obrigação nem cria nova autorização de envio. Não há segunda carteira.
6. Mesmo um POST 2xx/assinado não liquida. MonitorIA consulta o resultado persistido por POST `/result`, com `monitoria.aviso.query.v1` autenticado. Resultado `monitoria.aviso.result.v1` inclui message/tenant/digest/channel, revisão monotônica, accepted/rejected/in_progress/ack_unknown, provider ID, reasonCode restrito e duplicate. Duplica é metadado; não é autorização de envio.
7. Só após verificar HMAC, versão, identidade/digest/canal e estado, o serviço aplica prova + histórico + ledger numa transação. Accepted consome uma vez; rejeição definitiva comprovada libera; pending/unknown mantêm manual_review e capacidade retida. Revisões antigas não desfazem estado; prova contraditória não muda terminal aceito/rejeitado.
8. Reconciliador é **query-only**, com gate separado, sem cron/caller de produção. Não depende de delivery ON: deve continuar reconciliando obrigações quando envios forem pausados. Ausência de registro, 404/409/503, assinatura inválida/antiga, commit incerto e timeout nunca constituem rejeição. Logout/revogação/exclusão posterior não apagam obrigação já aceita.

O SQL do gateway para registrar reconciliação é infraestrutura CAS, não um verificador de provas do provedor. O futuro operador/adapter deverá obter confirmação verificável antes de registrar aceitação/rejeição. Uma referência de auditoria arbitrária não prova envio. Não há rota pública para essa mutação. Este ponto permanece bloqueador operacional.

## Evidências desta rodada

- MonitorIA TypeScript, **778/778 testes web** e build Next/Turbopack: PASS. Sem novos pacotes ou alteração das variáveis reais; build local usa placeholders públicos efêmeros.
- MonitorIA PostgreSQL **17.6** sem rede/portas públicas: **105 testes** (43 segurança, 13 financeiros, 37 backend, 12 contrato/ledger integrado). Migration completa sem patches, rollback, repetição com histórico/provas populados e comparação comercial da Pesquisa IA antes/depois da integração: PASS.
- Novos casos nativos: 12 permits concorrentes/um POST; 12 provas concorrentes/um consumo; TTL/fundo vencidos após hold; tenant/digest/canal incorretos; rollback conjunto de prova/ledger; unknown sem release; ACK tardio após revogação/exclusão de fonte/regra; fonte resolvida/evidência apagada/opt-in revogado antes da autorização final; RPCs negados ao browser; digest imutável e consulta sem contato pessoal.
- minhAi: TypeScript focado nas duas rotas, 20 testes Node + 20 comportamentais e PostgreSQL 17.6, incluindo concorrência, crash após begin, reconciliação CAS tardia e restart: PASS conforme relatório B. Build passou com placeholders sintéticos efêmeros; o build exige credenciais em construtores preexistentes não relacionados. Não se afirma TypeScript global verde do minhAi: limitações históricas constam no relatório B.
- Teste cruzado real de módulos TypeScript A/B: **PASS**, 12 transports concorrentes, um provedor simulado, perda da resposta após aceitação, consulta assinada durável, TTL posterior ao hold, liquidação mock uma vez, restart query-only e recibo ausente retendo capacidade. HTTP e portas SQL são simulados nesse harness; **não é um E2E comum com dois bancos reais**. As suítes SQL reais rodam separadamente.
- Reprodução cruzada, a partir do minhAi: `node tests/monitoria-cross-repo-simulated.cjs <worktree-MonitorIA>`. Fixture comum também é validada em cada CI; não se declara execução cruzada entre repositórios privados no CI sem essa evidência.
- Revisão independente identificou e orientou a correção do authorizer final; parecer favorável OFF condicionado aos testes/checks dos SHAs finais. Actions/Preview finais são registrados nas PRs, sem deploy manual.

## Migrations / fidelidade

| Arquivo MonitorIA ainda pendente | SHA256 atual |
|---|---|
| `20261015163000_avisos_phase2_rules_delivery_off.sql` — intacto | `f3efd44da1cd4d676db02db7fed6e066cca2584b765673cad8d8ac8631667218` |
| `20261015232500_avisos_durable_backend_off.sql` — contrato integrado novo | `7de11881ee9af0e211638cf970a00d2bbe06f47e3de61daf4679f5e87bb9b4de` |
| `20261015232501_avisos_active_rules_operational_gate.sql` — intacto/futuro bloqueado | `75e5b36d2046ab098e9e36ca4202602355ae8b655d58aba9fe54e57d0f6152c3` |

A migration ativa fica FORA de qualquer bundle OFF e recusa instalação padrão. No minhAi a migration original de recibos permanece intacta; operações adicionais continuam em security-draft e precisam ser versionadas/revisadas em bundle operacional antes de instalar. Nenhuma migration remota foi executada.

O schema MonitorIA é subconjunto real sanitizado + extensões sintéticas explícitas, não clone integral; gateway usa fixture local de seus recibos. Faltam paridade completa, plataforma GoTrue/Storage, restore e QA autenticado Standard/VIP. Não confundir scripts/suítes sintéticas com homologação operacional.

## Pareceres e próximos gates

- **Merge OFF:** favorável à revisão estrutural, condicionado a CI/segurança dos dois SHAs, sem automação aplicando migrations. Ambas as PRs continuam Draft; não houve merge.
- **Ativação:** bloqueada. Exige clone fiel, backup/restauração/Storage, executor atômico/janela/locks, aprovação específica das migrations, QA Standard/VIP/MFA/evidências e ciclo de consentimento, credenciais com escopo aprovado, certificação dos provedores/antirreplay e adapter/operador de reconciliação com prova externa verificável.
- Primeiro instalar/homologar consultas duráveis, depois canário com orçamento baixo; só ativar envio/cobrança sob autorização posterior. Query deve continuar disponível no rollback de entrega. UNKNOWN nunca é liberado por TTL ou por ausência de resposta.
- Nenhum Push, Meta, APIBrasil, envio, débito real, segredo, env, cron ou deploy manual. Interface, Agent 1.0.3, PWA/TWA, onboarding, pagamentos, Pesquisa IA, demais produtos e PDV Legal preservados.
