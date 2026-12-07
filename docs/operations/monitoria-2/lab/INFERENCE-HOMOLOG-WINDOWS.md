# Piloto integrado da ConviteIA no Windows

Siga o [procedimento do Inference](https://github.com/BigCorps/MonitorIA-Inference/blob/work/inference-historical-validation/docs/operacional/PILOTO-HIBRIDO.md) e o [documento canônico de produto](https://github.com/BigCorps/MonitorIA/pull/266). Este ambiente usa o projeto Supabase isolado `mmbsduknxpryupaftssf`. O Preview serve apenas as rotas do piloto. O pareamento usa código de uso único. Após registrar a chave Ed25519 da instalação, as requisições do Agent exigem prova de posse. O broker, o receptor de telemetria e a captura local têm credenciais distintas.

## Instalação em estação nova

1. Baixe o [Inference RC.3.2 x64 com captura compartilhada](https://github.com/BigCorps/MonitorIA-Inference/actions/runs/47882227941/artifacts/16086329202), no SHA `38a9f35fc03b89d1257a56022a5b5a99f930c346`. Extraia o ZIP. Compare `MonitorIA-Inference-1.0.0-rc.3.2-Windows-x64-Setup.exe` com seu `SHA256SUMS.txt` via `Get-FileHash -Algorithm SHA256`. Instale como administrador e prepare o perfil **Essencial** na bandeja. Ele provisiona YOLOX e FFmpeg com hashes fixados. Deixe a configuração das câmeras para o Agent.
2. Abra PowerShell como administrador e obtenha o identificador da estação.

   ```powershell
   Set-Location "$env:ProgramFiles\BigCorps\MonitorIA-Inference 24h"
   & .\runtime\python.exe -I .\deploy\windows_launcher.py --station-data --installation-id
   Get-Service MonitorIAInference
   ```

   Envie à administração apenas o identificador exibido. Ele vincula o arquivo privado à instalação local.
3. Baixe o [instalador oficial Windows 24h do Agent 1.0.9](https://github.com/BigCorps/MonitorIA-Downloads/releases/download/rc-v109-339046a946a8-windows-247/MonitorIA-Setup.exe) para instalar o serviço, os auxiliares DPAPI e o FFmpeg. O SHA-256 desse instalador é `2325210183404d6da5010ab329794844f01b853f49cf7337ba194cc7ac081066`. Feche qualquer tela de pareamento do instalador. Baixe também o [executável privado candidato do Agent](https://github.com/BigCorps/MonitorIA/actions/runs/47882229788/artifacts/16086323569), no SHA `7047a49fd3729c757255d6e2df8916fd7240ed60`, e compare com o manifesto dele.
4. Na estação exclusiva do piloto, confirme o caminho de `MonitorIAAgent` e verifique que a instalação é nova. Pare o serviço, salve a cópia do executável original e substitua somente o núcleo. O caminho padrão é o seguinte. Ajuste a primeira origem para a pasta em que extraiu o executável candidato.

   ```powershell
   Get-CimInstance Win32_Service -Filter "Name='MonitorIAAgent'" | Select-Object Name,StartName,PathName
   $agentRoot = "$env:ProgramFiles\MonitorIA"
   $pilotExe = "$env:USERPROFILE\Downloads\Agent-Piloto\monitoria-agent-inference-pilot.exe"
   Stop-Service MonitorIAAgent
   Copy-Item -LiteralPath "$agentRoot\monitoria-agent.exe" -Destination "$agentRoot\monitoria-agent-original.exe" -ErrorAction Stop
   Copy-Item -LiteralPath $pilotExe -Destination "$agentRoot\monitoria-agent.exe" -Force -ErrorAction Stop
   Start-Service MonitorIAAgent
   ```

5. Receba da administração o código privado de uso único e execute o pareamento na origem dedicada. Digite o código quando o Agent pedir. O texto padrão da CLI pode mencionar uma câmera nula, pois este pareamento vincula o local, com duas câmeras configuradas no backend.

   ```powershell
   & "$agentRoot\monitoria-agent.exe" pair --url 'https://monitoria-inference-homologacao-git-mon-e20b9d-ithiels-projects.vercel.app'
   & "$agentRoot\monitoria-agent.exe" status
   ```

6. A administração acompanha a prova de posse, o heartbeat e a configuração pausada. Receba o `ConfigureHybrid.json` pelo canal privado. Aplique em PowerShell elevado no diretório do Inference. O serviço reinicia automaticamente. Reinicie o Agent em seguida para reler a configuração local de captura.

   ```powershell
   Set-Location "$env:ProgramFiles\BigCorps\MonitorIA-Inference 24h"
   & .\deploy\windows_service.ps1 -Action ConfigureHybrid -HybridConfiguration 'C:\PilotoPrivado\ConfigureHybrid.json'
   Restart-Service MonitorIAAgent
   Get-Service MonitorIAInference, MonitorIAAgent
   ```

7. Vincule cada endereço no Agent com o comando interativo `camera --id` e o ID isolado fornecido pela administração. Digite a URL somente no prompt local protegido. A API de configuração mantém `monitoringEnabled=false` enquanto o ensaio estiver pausado. A administração verifica a primeira amostra de telemetria da estação ainda ociosa.

## Liberação do ensaio e retorno

Mantenha pausadas as duas câmeras até a autorização explícita do operador. Confirme a correspondência física das câmeras com os perfis reaproveitados, orientação e enquadramento. As linhas direcionais exigem confirmação quando o perfil contém só uma zona. Use a ativação temporária por câmera, com data de expiração e broker em `shared_capture`. Use o relógio do Agent para medir a cobertura. Mantenha o despacho Luna desligado e o Inference em modo determinístico com Qwen desligado. Revise recomendações de fallback e casos inconclusivos sem converter projeções em economias observadas.

Em caso de reversão, pause as câmeras no Supabase de homologação, drene ou encerre as pendências com diagnóstico e execute `DisableHybrid` no Windows. Para restaurar o Agent anterior, pare `MonitorIAAgent`, recoloque `monitoria-agent-original.exe` e reinicie o serviço. Preserve seu estado e mantenha a estação de homologação separada dos serviços de produção.
