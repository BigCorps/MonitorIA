# Fixture do monitoria-ci-lab

O fixture contém uma página estática, Node 22 e zero dependências de aplicação. O exportador lê quatro scripts e dois workflows de um commit da MonitorIA, preserva a máquina de estados de publicação e gera somente arquivos do laboratório. A validação web do fixture confere a página e a sintaxe dos scripts. A atestação usa a `main` protegida, o SHA do checkout, o ID obtido pelo path do workflow no GitHub, a tentativa e o job de emissão de status. O build Vercel e o coordenador verificam essa evidência independentemente.

## Preparação administrativa

1. Disponibilizar um repositório público dedicado `<owner>/monitoria-ci-lab` e um projeto Vercel dedicado `monitoria-ci-lab`. O verificador lê a API pública do GitHub sem credencial, como no fluxo da MonitorIA. Usar IDs próprios e um alias `monitoria-ci-lab*.vercel.app`. Homologar o ruleset de mantenedor único (PR, check obrigatório estrito, resolução de conversas, sem bypass/force push/exclusão) antes da ativação em produção.
2. Da raiz da branch de revisão, exportar o commit a ensaiar para um diretório novo.

   ```sh
   node docs/operations/phase-2.2b/monitoria-ci-lab/assemble.mjs \
     <commit-da-revisao> <diretorio-novo> <owner/monitoria-ci-lab> \
     <id-numerico-do-repositorio> <id-do-projeto-vercel> <alias-vercel-app>
   ```

   Subir o conteúdo como histórico novo no repositório de ensaio. O exportador recusa o repositório, o projeto e os aliases de produção. Os workflows ficam no repositório gerado e o fixture desabilita o deploy automático por Git.
3. Vincular o projeto ao repositório descartável. Usar *Production Branch* `main`, Node 22 e expor as variáveis de sistema Git da Vercel. Desligar a atribuição automática de domínios. Com a `main` protegida, verificar `GET /repos/{owner}/monitoria-ci-lab/actions/workflows/validate-web.yml` e executar **Validate Web App → Run workflow → main**. Confirmar `monitoria/web-production-sha` no SHA atual e o ID do run. Manter `MONITORIA_CI_LAB_RELEASE_ENABLED` ausente ou diferente de `true` durante o bootstrap.
4. Registrar um deploy Git de referência para o alias, com o SHA qualificado e `autoAssignCustomDomains: false`. Antes de instalar o Deployment Check, promover essa referência no laboratório e comprovar `READY/PROMOTED`. Usar o [JSON do check](../vercel-lab-deployment-check.json) no projeto descartável.
5. Somente para a rodada coordenada do laboratório, configurar a variável `MONITORIA_CI_LAB_VERCEL_TEAM_ID` e a credencial `MONITORIA_CI_LAB_VERCEL_RELEASE_TOKEN`, restrita ao projeto de teste, no ambiente GitHub `monitoria-ci-lab-release` liberado apenas à `main`. Ativar `MONITORIA_CI_LAB_RELEASE_ENABLED=true` no laboratório e disparar uma nova qualificação. Ao encerrar o ensaio, desligar o coordenador do laboratório.

## Evidências do ensaio

- **Isolar a resposta do provedor.** Com o coordenador do laboratório desligado, usar temporariamente um contexto de diagnóstico no check, por exemplo `monitoria/ci-lab-provider-probe`. O candidato tem a qualificação normal, mas o contexto de diagnóstico pode ficar ausente, pendente, falho ou aprovado apenas no SHA vizinho. Tentar promover via API do laboratório e registrar que o alias continua no deploy de referência. Se a falha encerrar o check, usar um novo candidato. Remover o check temporário e restaurar o contexto `monitoria/web-production-sha` para a rodada completa.
- **Conferir o vínculo com o CI.** Um status sintético num SHA sem run válido deve ser recusado pelo verificador independente. Para o caso positivo, mudar a página estática, qualificar a nova ponta e guardar o vínculo entre SHA, run, tentativa, job de status e check run Vercel. Confirmar `READY/STAGED` e checks concluídos antes de promover. Após a aceitação da API, conferir que o alias serve o SHA correto em `READY/PROMOTED`.
- **Repetir e concorrer.** Requalificar um SHA já servido e conferir zero novos POSTs. Em outro ensaio, avançar a `main` enquanto o primeiro candidato está em preparo. Confirmar que a revisão antiga fica sem promoção e que o coordenador resolve a promoção pendente antes de iniciar outra. Registrar SHA, IDs e resultados de promoção sem credenciais.

O alias `*.vercel.app` comprova o comportamento daquele alias. A semântica de promoção de domínio customizado requer um domínio descartável autorizado. As chamadas e a matriz completa estão no runbook. [Ensaio isolado de Deployment Checks](../../VERCEL-PHASE-2.2B-WEB-CI.md#ensaio-isolado-de-deployment-checks)
