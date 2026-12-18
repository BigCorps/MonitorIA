# MonitorIA — Fase 2.2B de builds e publicação web

Base `a4ca15fdbfdd110b148c40dbc6898c87272d3b22`, branch `perf/phase2-2b-web-ci`. A ativação tem uma etapa própria, com testes negativos e configuração por um responsável autorizado. [Plano oficial, Prioridade 2, item B](../releases/MONITORIA-AGENT-1.1.0-BASELINE.md#prioridade-2--vercel-redução-de-custo-operacional-sem-regressão) · [Fase 2.2A](VERCEL-PHASE-2.2-WEB-CI-BASELINE.md) · [Política permanente](GITHUB-ACTIONS-COST-GATES.md)

## Decisões implementadas

- `npm run prepare:web` prepara o ESM do Vídeo Lab e o decoder Linux x64. O FFmpeg do navegador vem do pacote validado por `npm ci`. O decoder confere SHA-256 do gzip e do executável e precisa decodificar um MP4 sintético antes de instalar o artefato. Um cache inválido é substituído somente após essas verificações.
- O CI instala FFmpeg e ffprobe, valida os wheels Linux x64 para Python 3.12 e prepara MediaMTX 1.21.1, YOLOX-nano e Docker antes de `npm test`. Entram na suíte os dois cenários MediaMTX, o teste PostgreSQL cloud-assisted, o pipeline ONNX CPU e as três decodificações do FFmpeg fixado. Qualquer skip impede a qualificação. Os testes nativos dos Avisos em PostgreSQL 17.6 continuam em etapa própria.
- Os 61 arquivos, que executavam 374 testes no prebuild da baseline, continuam na suíte completa e no fallback. No CI, `npm test` roda uma vez e `npm run build:from-prepared` compila usando os componentes preparados. O `npm run build` padrão executa o fallback. O pós-build existente roda nos dois caminhos.
- Os caches de download npm e mídia têm chaves exatas por sistema, arquitetura, versão de Node e lockfile. O npm também inclui a versão do npm, e a mídia inclui os scripts com versões e hashes. As entradas contêm arquivos de download. A instalação e a preparação conferem a integridade mesmo em cache hit.
- O PR usa o check `MonitorIA Web Review`. Mudanças puramente documentais ou nativas sem dependência web passam pela classificação barata. Testes, workflows e módulos compartilhados exigem a suíte. Quando o GitHub gera outro SHA de merge, o novo SHA recebe homologação própria. Reexecutar o job de reporte após erro de transporte reaproveita o teste concluído no mesmo run.
- O Linux PDV deixa de compilar por mudança só de API, aplicação, teste web ou workflow. Alteração nativa no Agent continua no fluxo existente, incluindo qualificação manual. A assinatura e a publicação legadas do piloto continuam restritas aos pushes de Agent na `main`. A matriz Gate 1 fica limitada ao código de PoP, ao parser HTTP e às suítes que a matriz executa. O CI web continua verificando autorização, isolamento e replay.
- `node scripts/ci/web-change-scope.mjs vercel` retorna 0 para ignorar e 1 para continuar. Ignora branches técnicas, SHA repetido e mudanças fora dos insumos de deploy. Em `main` e `staging`, compara a base bem-sucedida da Vercel com a árvore candidata. Com base ausente ou ancestralidade incerta, permite o build e deixa a autorização com o guard. Renomear um arquivo para uma pasta ignorada ainda conta como remoção no caminho original.

## Autorização de produção

O job que escreve o status `monitoria/web-production-sha` usa permissão de escrita limitada a status e roda sem checkout. Só publica sucesso para um push qualificado de `refs/heads/main`, com SHA de saída igual ao SHA do evento. PR, execução manual ou classificação sem qualificação deixam o status ausente.

O contexto de um commit status pode ser escrito por outro workflow com permissão. Por isso, o comando alternativo `npm run build:vercel` verifica a qualificação na API pública do GitHub antes de preparar componentes ou executar Next. Exige checkout Git íntegro, metadados Vercel correspondentes ao checkout, ponta protegida da `main`, run concluído com sucesso do workflow `validate-web.yml` (ID `353486082`) e todas as etapas obrigatórias aprovadas na tentativa correspondente. Um step pulado, run de PR ou de outro workflow, SHA antigo ou falha na API impede o build produtivo. O modo preview admite apenas `staging`. A consulta usa metadados públicos e fecha em caso de erro ou limitação da API.

A consulta ao GitHub retornou `protected: false` para a `main`, sem regras aplicadas. O guard recusou o SHA real da baseline nessas condições. Deployment Checks somam uma barreira na atribuição do domínio. Antes de mudar o Build Command, é necessário demonstrar que o check exigido no projeto prende o domínio ao SHA enviado. [Deployment Checks](https://vercel.com/docs/deployment-checks) · [Proteção de branches GitHub](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)

## Ordem de ativação após revisão e autorização

1. **Proteger a main.** Em *GitHub → Settings → Rules → Rulesets*, aplicar uma regra a `refs/heads/main`. Exigir PR, aprovação de mantenedor e do último push, invalidar aprovações antigas, exigir aprovação de CODEOWNERS e branch atualizada, e bloquear force push e exclusão sem bypass normal. Exigir o contexto exibido pelo check `MonitorIA Web Review` do App GitHub Actions. Configurar CODEOWNERS com os mantenedores efetivamente responsáveis por `.github/`, `scripts/ci/`, scripts de preparo, `package*.json` e `vercel.json`. Esta fase usa o check estrito de PR. Uma futura Merge Queue precisa de validação de `merge_group` antes da adoção.
2. **Validar com o build padrão.** Num PR técnico, conferir a aprovação web e a ausência dos gates nativos. No primeiro push qualificado à `main`, conferir SHA, execução dos perfis e o commit status de produção. Exercitar ausência de status para teste falho, cancelado e classificação sem suíte.
3. **Provar o bloqueio Vercel.** O projeto vinculado está num time Vercel Pro. Em *Settings → Build and Deployment → Deployment Checks*, adicionar para **Production** o check do GitHub `monitoria/web-production-sha` quando disponível. Manter a atribuição do domínio condicionada ao check. Num projeto de ensaio autorizado, verificar aprovação, contexto ausente, SHA vizinho, tentativa com step pulado e status homônimo sem run real. Restringir alteração do Build Command, deploy hooks, tokens, aliases e Force Promote aos responsáveis. Conferir SHA, origem Git e runtime real das funções. Se a política ou o comportamento não puderem ser comprovados, manter `npm run build`.
4. **Dar a produção um único acionador.** Manter *Production Branch* = `main`. Após autorização, a política versionada `git.deploymentEnabled: {"**": false, "staging": true}` reserva Git automático para homologação visual em `staging`. Em *Ignored Build Step → Custom*, configurar `node scripts/ci/web-change-scope.mjs vercel`. Ensaiar criação explícita por SHA de `main` com o Git automático desligado para ela. Conferir o SHA anterior recebido pela rotina de ignore quando o build anterior estiver READY sem domínio. Se ele puder apontar para uma revisão bloqueada, comparar com o deploy efetivamente publicado ao decidir ignorar um candidato. [Configuração Git](https://vercel.com/docs/project-configuration/git-configuration) · [SHA anterior](https://vercel.com/docs/environment-variables/system-environment-variables)
5. **Só então selecionar o build preparado.** Em *Build and Deployment*, configurar *Install Command* = `npm ci` e *Build Command* = `npm run build:vercel`. Para produção, aguardar a conclusão do run e do reporte do SHA atual no GitHub. Comparar com a última revisão publicada e buscar deploy existente para o mesmo SHA e ambiente. Se houver mudança implantável e for o primeiro deploy do SHA, criar uma vez o deployment Git usando `POST /v13/deployments` com a origem abaixo. Conferir no retorno projeto, destino, branch e SHA antes de acompanhar o check e o domínio. O CI termina antes do build Vercel, evitando espera faturável. [API de criação de deploy](https://vercel.com/docs/rest-api/deployments/create-a-new-deployment)

```json
{
  "name": "monitoria",
  "project": "prj_5YEoHm2nwgMhcQZooDGSYm4okdvk",
  "target": "production",
  "gitSource": {
    "type": "github",
    "org": "BigCorps",
    "repo": "MonitorIA",
    "ref": "main",
    "sha": "<SHA completo aprovado da main>"
  }
}
```

No ensaio, registrar um deploy funcional, um SHA sem mudança implantável e uma mudança visual em `staging` quando necessária. Em caso de build pronto aguardando check, corrigir o gate do deploy existente. Para falha transitória de build, repetir só a revisão aprovada após o diagnóstico. Se a criação Git explícita ou a separação de papéis não forem comprovadas, manter o fallback.

## Hotfix e rollback

- Hotfix usa PR curto e revisão imediata com o mesmo gate. Após o merge, aguardar o SHA exato ficar verde e publicar uma vez pelo fluxo Git aprovado. Se falhar só o reporte, repetir o job falho quando a mesma execução já tiver qualificado o código.
- Em regressão produtiva, usar o rollback da Vercel para o ID anterior aprovado. Verificar os domínios e a rota de saúde. Corrigir ou reverter por PR e retomar a atribuição de domínios com o novo SHA aprovado.
- Para desfazer a otimização, restaurar primeiro `npm run build` e manter as proteções enquanto o fallback é exercitado. Restaurar o Ignored Build Step ou os gatilhos Git anteriores só quando necessário, com autorização e mudanças separadas.

## Medições e critérios de homologação

A homologação local usou **Node.js 22.24.0**. Passaram `npm ci`, `npm run check`, os 2.205 testes da suíte (zero falhas e zero skips), `npm run build:from-prepared` e os 105 testes nativos de Avisos no PostgreSQL 17.6, em 129 s, incluindo as verificações complementares de rollback, segurança e migrações em banco descartável. O actionlint validou os três workflows. A revisão independente conferiu os campos do REST de Actions no run real da baseline e reproduziu a recusa da main desprotegida. Os testes do guard também recusaram SHA divergente, PR, workflow diferente, job sem etapas, etapa ignorada e falha. A suíte focal de proteção e inventário passou com 26 testes.

| Tempo de parede local | 2.2A | 2.2B |
| --- | ---: | ---: |
| Instalação em checkout limpo | 10 s | 11 s |
| TypeScript | 66 s | 60 s |
| Suíte web | 187 s (2.193 aprovados e sete skips) | 235 s (2.205 aprovados e zero skips) |
| Preparação explícita de volume pequeno em cache frio | incluída no prebuild | 5,6 s |
| Build web | 121 s (374 testes no prebuild) | 92,9 s (suíte já executada) |

O build local ficou cerca de **28 s menor**. A soma de preparação, TypeScript, suíte e build subiu aproximadamente **20 s** neste ensaio, que habilitou os sete casos antes condicionais. A medição registra tempos de parede locais e uma diferença de cobertura. Separar o custo da cobertura adicionada dos builds Vercel evitados é necessário para comprovar economia conjunta.

| Cache testado localmente | Frio | Quente | Corrompido |
| --- | ---: | ---: | ---: |
| npm | 19,5 s | 19,3 s | 16,1 s |
| Preparo web com decoder | 2,6 s | 1,4 s | 3,6 s |
| Ativos MediaMTX e ONNX | 3,0 s | 0,7 s | 3,1 s |
| Decoder no layout de cache da Vercel | 3,9 s | 1,2 s | 3,6 s |

O npm recuperou de propósito um tarball com SHA-512 diferente e conferimos a igualdade com o lockfile após a reinstalação. A preparação recuperou os três arquivos de mídia adulterados, validou hashes e executou o round-trip real do decoder. O cache da Vercel usa um subdiretório de `.next/cache` identificado por sistema, arquitetura, Node, lockfile e hash do gzip. Se uma entrada remota do Actions se mostrar repetidamente corrompida mesmo após a correção local, limpar a entrada sob autorização ou atualizar a chave do cache.

Os logs do deploy produtivo de referência confirmam a precedência de `engines.node=22.x` sobre o 24.x do painel. Como evidência separada de runtime, o Vercel CLI 69.2.0 empacotou localmente a baseline e a candidata. No ensaio da candidata em modo produção, todos os **12 manifests de funções** declararam `nodejs22.x`, com settings locais de 24.x. O conector não disponibilizou o manifesto do artefato já hospedado. Na ativação, conferir o runtime da função no detalhe do deploy autorizado ou no manifesto produzido pela mesma build. Node 22 permanece no projeto. [Versões do Node.js na Vercel](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) · [Build Output API](https://vercel.com/docs/build-output-api/primitives)

O job web da PR #346 levou 343 s e o da main, 498 s. O Linux PDV levou 34 s e a matriz Gate 1 somou 199 s de duração bruta de job (Linux x64 60 s, Linux ARM64 75 s e Windows 64 s). Duração bruta, minutos faturáveis e valor cobrado são grandezas diferentes. [PR #346](https://github.com/BigCorps/MonitorIA/pull/346) · [CI do PR](https://github.com/BigCorps/MonitorIA/actions/runs/50186285930) · [CI na main](https://github.com/BigCorps/MonitorIA/actions/runs/50187260632) · [PDV Linux](https://github.com/BigCorps/MonitorIA/actions/runs/50186285866) · [Gate 1](https://github.com/BigCorps/MonitorIA/actions/runs/50186285895)

O deploy produtivo `dpl_A886DfxGs4q3vHf9JgBtSmcxxZFV` usou Standard Build Machine de 4 cores e 8 GB, restaurou cache, informou 50 s de build e ficou READY em cerca de 65 s desde o início do build. O agregado disponível da equipe apresentou 504 Build CPU Minutes e US$ 1,764 no intervalo retornado pelo provedor (16/12/2026 às 08:00 UTC a 17/12/2026 às 08:00 UTC), sem atribuição isolada a este SHA. A API de faturamento GitHub não retornou o consumo do projeto para a credencial corrente. A cobrança pós-ativação ainda não existe.

Após ativar, comparar janelas equivalentes e amostras de cache frio e quente da mesma classe de máquina. Por SHA, registrar motivo, alvo, tentativa, skip, cache hit, duração p50/p95, Build CPU Minutes e custo Vercel, minutos faturáveis por runner e storage de Actions. Somar os custos atribuídos dos dois provedores. O rollout exige perfis completos sem skips, zero execuções nativas inesperadas, zero publicações com qualificação ausente, falha ou divergente e ganho demonstrado em builds redundantes ou no custo somado. Uma máquina alternativa só se justifica com melhora no total.
