# Pacote Windows — piloto diagnóstico de PDV

Estado: **preparado em fonte; nenhum instalador desta variante foi compilado, assinado ou enviado nesta etapa**. O piloto coleta janelas de atividade e evidencia observações experimentais. Não comprova compra completa, SKU ou conciliação real automática.

## Preparação do pacote

Workflow exclusivo: `.github/workflows/build-agent-pdv-diagnostic-pilot.yml`, com chamadas manuais/reutilizáveis guardadas por evento manual, repositório e branch `feature/pdv-integration-agent`. Não executa em push/PR. No modo de dispatch direto, informar o SHA exato revisado e confirmar que os gates de custo/Actions/storage foram conferidos. `publish_draft=false` é o padrão e executa apenas preflight; não inicia a compilação/assinatura Windows nem descarta um binário pago ao final. `publish_draft=true` habilita uma compilação/assinatura e preserva o resultado em draft prerelease privado com tag `pdv-pilot-*`, sem usar artifacts ou atualizar canais oficiais.

O Core usa `index-v106-pdv-pilot.ts`. Esse entrypoint ativa somente atividade/temporal e desativa explicitamente interpretação experimental de horários. O entrypoint oficial `index-v106.ts` permanece inalterado. Autorizações de organização/câmera/zona/terminal e direitos de vídeo continuam obrigatórios no servidor.

O workflow reaproveita WinSW, DPAPI, tray e FFmpeg assinados da distribuição anterior; mantém AppId, serviço e ProgramData. O arquivo entregue tem nome exclusivo com SHA de origem. Nenhum segredo, câmera ou credencial é embutido. A instalação atualiza o Agent da máquina piloto; não instala dois serviços nem deve ser oferecida aos outros clientes.

O GitHub exige um workflow manual registrado na branch padrão para disponibilizar o botão. Para evitar alteração da `main`, o arquivo já registrado `build-agent-v106-windows-pilot.yml` recebe **somente nesta branch do PDV** um encaminhamento manual para o novo workflow reutilizável. O arquivo da `main` permanece inalterado. A referência local `./.github/workflows/...` usa o mesmo commit do chamador; evento, repositório e ref também vêm do chamador e são novamente validados no workflow chamado. Referências: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow e https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows.

Passo único de compilação, depois da conferência dos gates: revisar o HEAD da branch e não prosseguir se ele divergir do SHA aprovado; GitHub → `BigCorps/MonitorIA` → Actions → `Build MonitorIA Agent 1.0.6 Windows PILOT (signed, no release)` → `Run workflow` → branch `feature/pdv-integration-agent` → `Run workflow`. **Esse clique solicita uma compilação/assinatura com preservação em draft e confirma a conferência prévia dos custos.** O encaminhamento prende o checkout ao SHA selecionado pelo dispatch e recusa outra branch/repositório/evento. Não repetir uma falha de assinatura/billing sem corrigir a causa. O resultado é um draft privado; o operador deve revisar/downloadar o pacote antes de entregar ao cliente.

Antes de distribuir são obrigatórios: compilação e self-test Windows reais, Authenticode e timestamp do Core/setup/uninstaller, teste de upgrade preservando dados, execução dos testes PDV com FFmpeg do pacote e conferência do download do draft por SHA-256. Assinatura presente não significa câmera homologada. Não mudar landing, Store, release atual ou links de atualização.

## Verificação pelo responsável

Baixar do draft revisado o EXE, `pilot-manifest.json`, `SHA256SUMS.txt`, este procedimento e `Verify-PdvPilotPackage.ps1`. Conferir origem/SHA do workflow. O manifesto e o script precisam vir dessa origem confiável; o manifesto não é uma assinatura criptográfica independente.

Em PowerShell, verificar sem executar o instalador:

```powershell
.\Verify-PdvPilotPackage.ps1 -PackageDirectory .
```

O script recusa hash, nome, origem, assinatura, publicador, timestamp ou janela de distribuição incompatíveis. A validade de sete dias é da distribuição/verificação; não é um desligamento remoto do programa já instalado. Não há opção de ignorar assinatura. Este repositório não recomenda contornar a política PowerShell da máquina.

Depois de o responsável validar e instalar o EXE assinado, os comandos são:

```powershell
& "$env:ProgramFiles\MonitorIA\monitoria-agent.exe" pdv-pilot-info
& "$env:ProgramFiles\MonitorIA\monitoria-agent.exe" pdv-pilot-readiness
```

`pdv-pilot-info` descreve somente o binário executado, sem rede ou serviço. `pdv-pilot-readiness` consulta o serviço local e diferencia identidade da variante, pareamento, configuração recente e atividade observada. `blocked` exige resolver os itens listados; `local_observation_only` ainda não prova upload/resultado. Aceite no servidor e estado da fila aparecem como `not_reported` enquanto o serviço não fornece esses fatos. O comando não imprime URL de câmera, token ou configuração bruta.

## Bloqueios atuais para enviar ao cliente

- Ainda executar o workflow Windows no SHA revisado com as credenciais de assinatura disponíveis, verificar o pacote e seu upgrade real. Nenhum destes resultados pode ser presumido pelos testes locais de TypeScript.
- Preparar o backend autorizado, migrations/gates e os vínculos reais de câmera/terminal/zona. O pacote sozinho não ativa o servidor.
- Validar captura e upload na câmera autorizada. O teste controlado deve registrar compras conhecidas e comparar manualmente as evidências/vendas, sem apresentar simulação como precisão real.
- Produtor operacional confiável da prova temporal e comprovação de compra completa continuam pendentes. `productionReconciliationReady` permanece falso em comandos e manifesto.

Reversão: desabilitar o gate da integração interrompe novas autorizações. Para voltar ao Agent comum, usar upgrade assinado aprovado, preservando ProgramData; não desinstalar para fazer rollback, pois a desinstalação explícita remove os dados locais.
