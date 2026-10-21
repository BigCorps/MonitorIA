# GitHub Actions — política permanente de custo, gatilhos e publicação segura

> Aprovado em 21/10/2026. Referência operacional obrigatória para qualquer alteração de CI no MonitorIA.
> A conta GitHub Free possui cotas limitadas; limpeza de artifacts pode levar 6–12 horas para refletir no backend do Actions.

## Incidente comprovado — 18/10/2026

- 904 execuções do Actions em um dia (41 em 17/10 e 62 em 19/10).
- 882 em `feature/agent-v104-hardening`, 826 por `pull_request`, 166 SHAs distintos.
- Gate1 207, Validate Web 163, 1.0.3 Foundation 151, Gate2 137, Gate3 Linux 119, Gate4 Windows 103.
- A matriz de Windows/Linux/ARM multiplicava execuções para cada commit do PR; Gate1 e Gate5 ainda tinham `push` na branch, duplicando trabalhos. O resumo bruto mensal até 21/10 era Linux US$18,62, Windows US$16,34, Linux ARM US$3,64, storage US$2,32, efetivamente cobrados US$0. **Isso não é uma fatura cobrada nem prova de 904 builds completos.**
- A release 1.0.5 falhou só ao executar `actions/upload-artifact`: `Artifact storage quota has been hit`. O executável Store estava compilado, assinado e testado, mas foi destruído com o runner ao final do job.

## Contrato imutável de gatilhos

1. **Web:** `validate-web.yml` executa PR/push com mudanças web e testes; ignora mudanças só de `agent/**`, instaladores, Linux packaging e documentação. `concurrency.cancel-in-progress: true` cancela teste obsoleto do mesmo PR. Nada de build nativo nesse workflow.
2. **Agent:** Gate1 segurança pode executar em PR com filtros e concorrência cancelável; Gate2 compilado, Gate3 upgrade Linux e Gate4 upgrade Windows são **somente manuais** (`workflow_dispatch`). O Gate5 lint não executa duas vezes (retirado `push` paralelo). Gates 1.0.3 Foundation só executam na main quando caminhos legados são alterados, ou manualmente.
3. **Release e assinatura:** todo build assinado para distribuir Agent é `workflow_dispatch` dedicado, ou evento de publicação versionado de uma única vez; não rodar em PR nem ao editar documentação. Usar `cancel-in-progress: false` para builds de distribuição.
4. **Preview:** validar branch com os testes baratos; selecionar os gates nativos **apenas** no marco de homologação e antes de merge/release, anotando commit e resultado.
5. **Sem contornar gates de segurança:** não usar saídas com assinatura inválida, não misturar pacote 24/7 com Store, não excluir dados locais no upgrade, não publicar Store sem teste de instalação silenciosa e consentimento.
6. **Retenção:** manter 3–7 dias para artifacts temporários novos, quando habilitados. GitHub Releases têm retenção independente. Nunca apagar tags/releases atuais, blobs já publicados, chaves nem binários necessários a rollback.
7. **Antes de lançar um workflow pesado:** conferir conta/billing Actions Storage, último run, SHA, segredo de assinatura, disponibilidade de Blob, arquitetura e versão. Se storage estiver cheio, não repetir compilação para testar a mesma falha. Cota recalculada pelo GitHub em 6–12 horas.
8. **Controle pós-mudança:** validar no Actions que um PR exclusivo de docs/web não lançou Windows/Linux. Verificar separadamente `Actions Linux`, `Actions Windows`, `Actions Linux ARM`, `Actions storage`, billing bruto e billed.

## Distribuição Microsoft Store 1.0.5 sem artifact

Workflow dedicado `.github/workflows/build-agent-v105-store-direct-blob.yml`.
- Executa **Windows somente**, a partir do mesmo Core v1.0.5 e de compilações assinadas da RC oficial.
- Valida Authenticode + timestamp, assinatura do Setup/uninstaller, instalação silenciosa sem autostart, desinstalação e separação do Windows Service.
- Não depende de `actions/upload-artifact` nem de `actions/download-artifact`.
- Salva um **Release GitHub separado e imutável de preparo da Store** usando tag `store-prep-v1.0.5`, nunca `agent-v*` (essa última aciona builds legados).
- Com `BLOB_READ_WRITE_TOKEN` como secret do repositório, publica opcionalmente em um caminho exclusivo `agent/1.0.5/MonitorIA-Store-Setup.exe` via `@vercel/blob`. Não sobrescreve caminhos existentes e confirma SHA-256. Na ausência do secret, baixa-se o EXE do GitHub Release e o operador faz o upload manual ao Blob. **Não colar tokens em logs/chat.**
- A URL HTTPS pública do Blob, não a URL autenticada de um repositório privado, é a que deve ser informada ao Microsoft Partner Center. O envio para certificação exige ação humana; o pipeline não faz submissão automática.
- **Ponto pendente:** sem token disponível ao GitHub Actions, o Blob não é atualizado. Nunca alegar que foi atualizado sem URL + hash verificados.

## Checklist para futuras mudanças
- [ ] Isolar feature branch
- [ ] Avaliar paths e concurrency
- [ ] Web/docs não ativam testes nativos
- [ ] Gates manuais para compilação, upgrade e assinatura
- [ ] Testes/checks do escopo e artefatos assinados validados
- [ ] Retenção curta, sem publicação automática não autorizada
- [ ] Registrar release, hash, Blob, aprovação Store e plano de rollback
