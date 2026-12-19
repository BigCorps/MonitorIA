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

## Qualificação web e filtros da Fase 2.2B

- O PR classifica o conteúdo do diff e conserva o check barato para documentação ou código nativo independente. Na `main`, a qualificação também considera o diff desde o SHA servido nos domínios, com suíte completa se essa base não puder ser comprovada. O CI cobre testes, workflows e o grafo de módulos web compartilhados em `agent/src`, inclusive Mosaico VIP e RTMP.
- Mudança só no backend, nas APIs de PDV ou nos seus testes recebe a cobertura do CI web. O Linux PDV conserva o gatilho para mudanças no Agent além do modo manual. A matriz Gate 1 acompanha as primitivas e o contrato HTTP de PoP com paths específicos.
- O prebuild legado continua como fallback. A troca do comando de produção exige provar o vínculo entre SHA, CI e autorização de domínio, conforme o [guia de ativação e rollback](VERCEL-PHASE-2.2B-WEB-CI.md).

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

## Distribuição oficial Agent 1.0.5 sem artifacts — Windows 24/7 e Linux

- Workflow `.github/workflows/build-agent-v105-direct-release.yml`: um único disparo ao integrar o próprio arquivo na `main`. Futuras execuções somente manuais (`workflow_dispatch`).
- Gate obrigatório `contract` antes de qualquer pacote. Windows 24/7 tem Authenticode/timestamp e os mesmos testes de separação da Store; Linux x64 e ARM64 usam os mesmos testes de instalação, reinicialização, preservação de dados e `systemd`.
- Os três pacotes são verificados e enviados diretamente para a prerelease transitória `agent-stage-v1.0.5`, **sem `actions/upload-artifact`**.
- A publicação final faz download dessa prerelease + Store assinada em `store-prep-v1.0.5` com SHA-256 fixado `bd63a27427ec2ac87601a931ab2f89ca29481af0a0badc16fd1bcecca62d9e6c`; compara o SHA-256 de cada arquivo com o digest entregue pela API do GitHub; assina `SHA256SUMS.txt` com Ed25519 e verifica a fingerprint ancorada. Somente então cria a release oficial `agent-v1.0.5`.
- Antes da tag final, os gatilhos `agent-v*` dos workflows legados 1.0.2 (`build-agent.yml` e `build-agent-linux.yml`) precisam estar desativados, para impedir novas compilações antigas e consumo duplicado.
- **Não altere as URLs e a versão recomendada da landing até confirmar a release oficial com 4 arquivos + SHA256SUMS, e validar se os links são públicos para clientes sem login GitHub.** Se o repositório privado bloquear download anônimo, publicar em Vercel Blob com URL HTTPS exclusiva 1.0.5 e alterar o roteamento com gate/rollback.
- A instalação da Store já submetida à Microsoft utiliza Blob próprio e **não é substituída por esse workflow**. A release anterior 1.0.4 fica intacta para rollback.

## Fase 2B.1 — reaproveitamento estrito da prova web

O PR continua rodando **toda** a qualificação, inclusive testes de mídia real, Python, PostgreSQL e build. Um job separado, read-only, em runner novo, verifica o SHA de integração de `pull_request` e sua árvore Git contra a saída do job integral. Esse job não executa código do candidato, nem recebe credenciais de produção. A prova fica nos metadados oficiais de jobs, não em comments, logs, labels, artefatos ou afirmações do PR.

Apenas um push protegido da main poderá reaproveitar a prova se o SHA anteriormente servido for o primeiro pai, o merge tiver dois pais, e a árvore do segundo pai **e** a árvore independentemente atestada forem idênticas à árvore final. O PR deverá ser o exato PR interno já integrado, com head/base vinculados, workflow oficial, última tentativa bem-sucedida anterior ao merge, todos os steps da suíte integral bem-sucedidos e atestação independente. API ausente, metadado incompleto, status divergente, resolução de merge, branch atrasada, publicação anterior ainda pendente ou qualquer alteração fora da allowlist sempre leva ao CI integral. Limitar inicialmente a CSS de apresentação dos painéis eventos/gravações/inteligência/sessões e os dois componentes de mídia explicitamente listados; apenas modificações de arquivos existentes. Qualquer alteração de workflow, dependência, fiscal, auth, API, banco, testes ou fonte não listada exige CI integral. Não ampliar a allowlist sem revisão.

Mesmo quando há reaproveitamento, a main conserva checkout e registro do SHA exato, reporter autenticado e coordenador exclusivo. Tanto o coordenador quanto o guard Vercel consultam independentemente o GitHub para comprovar a mesma árvore e todos os passos; não aceitar um status ou job homônimo isolado. Se a verificação externa não puder ser concluída, não publicar. Para recuperação, usar `workflow_dispatch` da main atual protegida (sempre integral) e o coordenador existente; nunca promover manualmente um SHA não qualificado.

A primeira publicação desta política necessariamente usa o CI integral (mudança no pipeline). Na próxima alteração real elegível, verificar metadados da atestação e tempo comparável, sem inventar alteração em produção apenas para testar. Baseline registrado na Fase 2.2B: 343 s PR + 498 s main, sem Vercel. Objetivo de redução de tempo e custo não comprovado até observar ao menos uma reutilização real. Não reduz testes do PR, não usa bypass para urgência, não altera configuração de cliente ou release nativa.
