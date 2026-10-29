# Transferência do pacote PDV assinado para o Downloads

Workflow manual já registrado: `publish-agent-v105-public-downloads.yml`, apenas na branch `work/pdv-pilot-transfer`. A `main` permanece inalterada. O fluxo usa o pacote de uma execução Windows concluída com sucesso; não recompila, não assina novamente, não usa cache ou Actions artifacts.

Os inputs ficam presos ao SHA/run revisados no script. Uma nova execução de origem exige atualizar os dois valores após revisão. O workflow verifica conclusão, SHA, branch, arquivo de workflow e evento manual; encontra o draft privado por listagem e ID, evitando endpoints de tag que podem retornar 404 para drafts. Exige exatamente cinco assets, SHA/digests da API, manifesto diagnóstico com gates desligados e verificador correspondente ao fonte revisado. O README público é gerado especificamente para o cliente.

O `GITHUB_TOKEN` lê somente a origem privada. O secret existente `MONITORIA_DOWNLOADS_PUBLISH_TOKEN` é utilizado somente para criar/verificar um **draft prerelease não publicado** no repositório Downloads. Nenhum valor é impresso, copiado ou alterado. Os demais secrets de assinatura não são usados. O destino tem tag única `pdv-pilot-<source12>-<runId>`; se já existir, o fluxo para para inspeção, sem sobrescrever nem republicar. Faz download de retorno dos cinco assets e confere digests.

Execução: Actions no repositório privado → `Publish MonitorIA 1.0.5 installers publicly` (nome registrado na main) → Run workflow → **work/pdv-pilot-transfer** → conferir SHA/run → Run workflow. O nome do workflow na branch identifica a transferência PDV. O resultado é draft para revisão e download pelo responsável, não um link anônimo para clientes. Publicar o draft exige autorização própria; não altera `latest`, o site, o Agent oficial ou a Store.

O pacote continua diagnóstico e aguarda homologação real. Instalar não ativa o backend nem substitui a autorização de câmera, terminal e zona. O operador deve baixar os cinco arquivos do draft e verificar o pacote antes de instalar. Não desinstalar a versão anterior para atualizar.
