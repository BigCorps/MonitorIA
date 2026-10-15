# Avisos — correção financeira PostgreSQL 17.6

## Resultado e escopo

Dois bloqueadores reproduzidos na versão anterior e corrigidos na migration **ainda não instalada** `20261015163000_avisos_phase2_rules_delivery_off.sql`. Nenhuma migration histórica aplicada foi editada. Não há worker, inscrição, envio ou débito real habilitado. Regras continuam draft/paused, entrega OFF e PRs Draft. minhAi PR64 permanece no SHA `40d42262deb5df170e1056ac3a6513367f639978`, sem alterações desta rodada.

## Política financeira

| Situação | Comportamento |
| --- | --- |
| TTL expira antes de claim válido | Liberação segura; um novo envio não pode backdatear hold |
| Claim aguarda lock até TTL/fundo vencer | Revalidação após lock rejeita o claim, sem hold |
| sending/manual_review com ACK desconhecido | Reserva continua ocupando capacidade, independentemente do TTL |
| Rejeição definitiva comprovada pelo backend futuro | Histórico failed, depois release idempotente; não se inventa aceitação/reembolso |
| ACK aceito, inclusive tardio | Consome uma vez a reserva/fonte original que estava válida no claim |
| Fonte vence depois do claim | Não autoriza novos consumos; somente o hold preexistente pode liquidar |
| Complete já executado | Retorna duplicate, sem novo débito/ledger |
| Fundo cancelado, corrompido ou sem capacidade de liquidar | Falha restritiva; reconciliação necessária, sem inventar crédito ou estorno |

`financial_hold_at` é atribuído pelo banco, não pelo cliente, imutável e validado após locks de reserva/fundo, com TTL, organização, período e capacidade. Não há grandfather automático de históricos sem prova de hold. Um envio rejeitado não pode voltar a sending reutilizando o hold. Referências financeiras e históricas continuam imutáveis.

A política de ACK tardio não estende a validade comercial da franquia/pacote: a cobrança finaliza uma reserva assumida quando o fundo ainda era válido. Saldo vencido continua indisponível para novas reservas e na resposta de saldo disponível. Enquanto existe hold, a expiração do pacote fica adiada; unidades não retidas também permanecem inacessíveis pela validade, e são expiradas após a última reconciliação. Não se devolve crédito vencido por presunção.

## Adaptação mínima dos contratos compartilhados

As seis definições canônicas foram preservadas fora das condições específicas de Avisos:

- `reserve_assistant_interaction` e `assistant_balance_snapshot`: contam reservas vivas **ou retidas por Avisos**, sem depender apenas do TTL.
- `complete_assistant_interaction`: considera o instante validado do hold somente para a validade da fonte daquele Aviso; mantém contadores, saldo, ledger, row locks e idempotência existentes. Verifica FOUND antes de reportar liberação/conclusão.
- `release_assistant_interaction`: trava a reserva, revalida hold e retorna false quando o ACK é desconhecido.
- `expire_assistant_reservations`: trava cada candidata e revalida hold depois da espera; libera somente o que realmente foi atualizado.
- `process_assistant_credit_expirations`: depois do lock do pacote, verifica holds em nova consulta antes de expirar o saldo. Necessário para preservar a fonte do ACK tardio.

O guard do ledger deixa de suprimir UPDATE silenciosamente: transições ilegítimas falham explicitamente. Não há segundo saldo/carteira. Novos helpers privados não são executáveis pelo navegador; CREATE OR REPLACE preserva os ACLs existentes. Um preflight de assinatura exata, SECURITY DEFINER, volatilidade e hash do corpo recusa definições compartilhadas divergentes, em vez de sobrescrever evolução comercial desconhecida. Manifesto: `tests/avisos-postgres/shared-contract-manifest.json`.

Ordem usada no claim/complete: reserva → fundo; o claim já possui seu próprio row lock do dispatch. O guard do ledger não trava dispatch. Expiradores não adquirem o lock inverso de reserva enquanto seguram fundo. O futuro reconciliador deve adquirir dispatch antes de chamar complete e alterar histórico na mesma transação; não se criou um reconciliador/worker parcial nesta rodada.

## Evidências reproduzíveis

Comando: `bash tests/avisos-postgres/run.sh`.

- PG **17.6**, imagem `postgres@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94`, sem rede/portas e sem DSN externo.
- Baseline antigo: **exatamente dois testes falham**, reproduzindo a capacidade liberada pelo TTL e o JSON released sem persistência. Erros alheios não são aceitos como reprodução.
- Corrigido: **43/43 regressões de segurança** e **13/13 cenários financeiros** passaram.
- Financeiros: limite de um crédito para franquia/pacote e destinatários distintos; TTL e ACK tardio; fonte vencida; dupla conclusão concorrente; rejeição/liberação; saldo disponível; ledger; rollback; imutabilidade; corrida release/complete/expire; claim impedido após espera que ultrapassa TTL; expiradores que aguardam locks e revalidam o hold comprometido.
- Comparação diferencial sem Avisos: saldo, reserve/complete duplicado, release, TTL, expiração de pacote e ledger tiveram os mesmos resultados nas definições anteriores e corrigidas. Isso comprova esses cenários, não homologação comercial integral.
- Migration completa: rollback de DDL, aplicação, repetição e repetição com digest de histórico populado preservado. Drift intencional de helper provoca rollback integral, preservando funções/histórico. Sem patches externos no arquivo executado.
- TypeScript PASS; suíte geral **755/755**; build web local PASS com placeholders públicos do CI. Checks/Preview finais devem corresponder ao SHA publicado, sem builds nativos.
- Revisão independente somente leitura: aprovou o escopo OFF e identificou a janela de relógio antes do lock, corrigida e coberta por regressão.

## Fidelidade e limitações

O antigo bootstrap mínimo foi substituído por um subconjunto schema-only real, sanitizado e versionado: 35 tabelas e 43 funções, sem dados pessoais/segredos. Detalhes e lacunas em `tests/avisos-postgres/SCHEMA-SUBSET.md`.

**Não é clone integral nem gate integral aprovado.** Faltam objetos e dependências, roles/extensões e plataforma Supabase completos, snapshot único consistente, recuperação física/Storage e QA funcional autenticado Standard/VIP. Os testes não enviam mensagens e não comprovam o comportamento de provedores, ACKs reais, MFA HTTPS ou sessões.

## Pareceres separados

1. **Correção financeira:** dois defeitos originais eliminados nos testes PG17.6, incluindo concorrência, e nova corrida de claim corrigida.
2. **Créditos existentes:** comparação diferencial dos casos sem Avisos passou; não houve mudança em código de pagamento ou migrations históricas. Revisar drift real dos seis helpers antes de instalar.
3. **Schema reconstruído:** avanço versionado e reproduzível, mas paridade integral pendente.
4. **Merge OFF:** favorável condicionado a revisão/checks finais e garantia de que merge não aplique migrations automaticamente; nenhuma autorização de merge implícita.
5. **Instalação/ativação:** dependem de autorização específica, clone fiel, backup/restauração/Storage, privilégios e janela de locks. Push depende de vínculo/revogação durável e QA de sessão/tenant. SMS/WhatsApp dependem de worker/antirreplay/revalidação de consentimento e evidências. Cobrança exige reconciliador transacional definitivo, limites globais/individuais atômicos e auditoria de ACK; estes contratos não autorizam débito de Avisos em produção.

SHA-256 da migration desta rodada: `f3efd44da1cd4d676db02db7fed6e066cca2584b765673cad8d8ac8631667218`.
