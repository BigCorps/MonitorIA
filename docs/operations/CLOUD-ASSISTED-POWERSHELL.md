# DataVirtua — instalação guiada pelo Windows

Alvo único: `45.231.133.85`, `vm-monitoria-cloud-01.vps.datavirtua.com.br`, Ubuntu22.04 x64. Nenhuma instalação/SSH/homologação desta VPS foi executada nesta entrega. Não usar a VM Dreams Foods/Emerson. [Runbook e limites](CLOUD-ASSISTED-VPS-RUNBOOK.md).

## 1. Primeiro bloco: somente diagnóstico

Antes de aceitar a chave do servidor, obter o fingerprint Ed25519 pelo console DataVirtua e comparar com o mostrado pelo SSH. Não usar StrictHostKeyChecking=no. Abrir o console do provedor e mantê-lo disponível. O prompt de autenticação do SSH é local; nunca enviar senha/chave/token por chat.

Copiar no PowerShell; não instala pacotes, muda SSH/firewall ou reinicia serviço:

```powershell
$Server = '45.231.133.85'
$Login = Read-Host 'Usuario SSH informado pelo provedor'
if ($Login -notmatch '^[a-z_][a-z0-9_-]*$') { throw 'Usuario invalido' }
$ReadOnly = @'
set -eu
hostname; uname -sm; cat /etc/os-release
printf '\nCPU/RAM\n'; nproc; awk '/MemTotal|MemAvailable/ {print}' /proc/meminfo
printf '\nDISCO\n'; df -h / /var/lib
printf '\nPORTAS\n'; ss -H -lntu
printf '\nSERVICOS\n'
for unit in ssh ufw nftables docker monitoria-agent mediamtx monitoria-cloud-firewall; do printf '%s: ' "$unit"; systemctl is-active "$unit" || true; done
printf '\nFINGERPRINT PUBLICO DO HOST\n'; ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
printf '\nPREEXISTENCIA\n'
for path in /var/lib/monitoria /etc/monitoria-cloud/inventory.json; do if test -e "$path"; then printf 'PRESENTE %s\n' "$path"; else printf 'AUSENTE %s\n' "$path"; fi; done
printf '\nFIREWALL (somente nomes das tabelas)\n'
if test "$(id -u)" = 0; then nft list tables 2>/dev/null || true; else sudo -n nft list tables 2>/dev/null || true; fi
'@
$ReadOnly.Replace("`r", '') | ssh -T -o StrictHostKeyChecking=ask "$Login@$Server" 'bash -s'
if ($LASTEXITCODE -ne 0) { throw 'Diagnostico incompleto; nao instalar.' }
```

**Retornar exatamente:** hostname, ID/VERSION_ID, arquitetura, CPU, MemTotal/MemAvailable, disco total/livre, lista de portas/protocolos, estados dos sete serviços, fingerprint público, presença/ausência dos dois paths e nomes de tabelas firewall ou permissão indisponível. Confirmar console alternativo acessível. Não retornar IP/URL de câmera, configurações, chaves, tokens, logs completos ou argv de processos. Depois de transferir os arquivos, `bash diagnose-host.sh` produz JSON sanitizado adicional com targetMatches, IPv4 esperado, listeners e contagem de tabelas.

Parar se hostname/IPv4/SO/arquitetura divergirem, houver Agent/MediaMTX/Docker ou firewall preexistente, recursos inferiores ao plano ou menos de24GiB livres para a primeira instalação (4GiB+reserva20GiB). Não renomear servidor, desinstalar ou apagar nada automaticamente. Falta de sudo/Python/OpenSSH deve ser resolvida pelo provedor/operador antes de continuar.

## 2. Preparação local: chave e downloads, sem comandos na VPS

Instalar Git/GitHub CLI/OpenSSH Client do Windows, se ausentes, por canais oficiais. Autenticar GitHub CLI pelo navegador (`gh auth login --web`, depois `gh auth setup-git`); não copiar tokens. O código é privado, os dois artefatos usados são públicos.

```powershell
$ApprovedCommit = Read-Host 'SHA completo da entrega validada do PR152'
gh repo clone BigCorps/MonitorIA MonitorIA-cloud -- --filter=blob:none --sparse --branch feature/cloud-assisted-integration
if ($LASTEXITCODE -ne 0) { throw 'Clone falhou' }
git -C MonitorIA-cloud sparse-checkout set infra/cloud-assisted docs/operations docs/integration
git -C MonitorIA-cloud checkout --detach $ApprovedCommit
if ($LASTEXITCODE -ne 0) { throw 'Checkout falhou' }
& .\MonitorIA-cloud\infra\cloud-assisted\Prepare-Windows.ps1 -ExpectedCommit $ApprovedCommit
if (-not $?) { throw 'Preparacao falhou' }
$Key = Join-Path $env:USERPROFILE '.ssh\monitoria_datavirtua_ed25519'
$Bundle = Join-Path $env:USERPROFILE ('MonitorIA-Cloud-' + $ApprovedCommit.Substring(0,12))
```

Os atributos Git da pasta mantêm LF mesmo no Windows; o helper recusa CRLF, arquivos não rastreados, alterações locais e extras/links no bundle. O helper gera Ed25519 somente se ainda não existe, pelo prompt local de passphrase do ssh-keygen, sem sobrescrever chave. Confere SHA do checkout, baixa os arquivos oficiais fixados, verifica SHA256, copia somente scripts e **chave pública** para o bundle e gera FILES.sha256. Não copia chave privada nem acessa a VPS. PowerShell5.1/7 previsto; execução real no Windows ainda pendente. Se a política local impedir .ps1, revisar/assinar o script conforme a política da máquina; não desativar a proteção global.

## 3. Transferir pelo acesso existente e cadastrar somente a chave pública

Usar o login inicial autorizado ou console do provedor. Nenhuma alteração em sshd/firewall nesta etapa. No PowerShell, `$Login` é o usuário já diagnosticado:

```powershell
ssh -t -o StrictHostKeyChecking=yes "$Login@$Server" 'mkdir -p ~/monitoria-cloud-staging; chmod 700 ~/monitoria-cloud-staging'
$Files = (Get-ChildItem -LiteralPath $Bundle -File).FullName
scp -o StrictHostKeyChecking=yes @Files "${Login}@${Server}:monitoria-cloud-staging/"
ssh -t -o StrictHostKeyChecking=yes "$Login@$Server"
```

Na sessão Linux autorizada, verificar arquivos e cadastrar o administrador dedicado. Se já é root, executar sem sudo; os scripts conferem o hostname e não estabelecem SSH:

```sh
cd ~/monitoria-cloud-staging
sha256sum -c FILES.sha256
sudo bash ./secure-host.sh prepare-key monitoriaops ./operator.pub
# Disponibilizar o bundle ao novo administrador, sem mover estado/segredos:
sudo install -d -o monitoriaops -g monitoriaops -m 0700 /home/monitoriaops/monitoria-cloud-staging
sudo cp -a ././ /home/monitoriaops/monitoria-cloud-staging/
sudo chown -R monitoriaops:monitoriaops /home/monitoriaops/monitoria-cloud-staging
```

Se o login inicial já era monitoriaops, não copiar o diretório sobre ele mesmo. O prepare-key só cria conta/chave/sudoers restritos ao administrador nomeado; não altera configuração sshd, firewall ou serviços do Agent. Não cadastrar chave de outra pessoa nem instalar o singleton install.sh do pacote.

## 4. Segunda janela PowerShell: provar login pela chave antes de instalar

Manter a sessão inicial e o console DataVirtua abertos. Em **outra janela**:

```powershell
$Key = Join-Path $env:USERPROFILE '.ssh\monitoria_datavirtua_ed25519'
ssh -t -i $Key -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o StrictHostKeyChecking=yes monitoriaops@45.231.133.85
```

Na segunda sessão Linux:

```sh
sudo -n true
cd ~/monitoria-cloud-staging
sha256sum -c FILES.sha256
bash ./diagnose-host.sh
# Somente depois de conferir o diagnóstico, segunda sessão por chave e console:
sudo --preserve-env=SSH_CONNECTION bash ./bootstrap-host.sh --confirmed-provider-console --confirmed-second-key-login
sudo python3 ./stage-artifacts.py --agent ./monitoria-agent-linux-x64.tar.gz --mediamtx ./mediamtx_v1.21.1_linux_amd64.tar.gz
```

Bootstrap instala dependências e ferramentas, mas não abre portas nem mascara firewall. Stage verifica os hashes fixos, aceita o diretório superior real do pacote1.0.6, prepara bibliotecas/FFmpeg/FFprobe e não executa install.sh. Ainda não há runtime pareado/ativo.

## 5. Solicitação real e manifesto por instalação

Depende de autorização posterior das flags **somente no Preview**, allowlist de operador e login/MFA normal. Não habilitar flags comerciais Production. Usar UI como owner/admin para solicitar no local original; viewer só acompanha. Operador usa APIs autenticadas ou o helper `operator-console.js` colado apenas no DevTools do Preview autorizado. Ele define funções sem enviar requisições automaticamente; não aceita tokens/URLs de câmera.

- `await monitoriaCloud.mine()` / `.queue()` — identificar requestId, organização, site e revisão atuais.
- `.diagnose(requestId, revision)`; depois `.qualify(requestId, revisionAtual, 'rtsp')` ou `'rtmp'`, somente após confirmar viabilidade/autorização da câmera adicional.
- `.prepare(requestId, revisionAtual)` — copiar o código temporário **somente** para o prompt oculto de pareamento. O helper remove pairingCode do resultado retornado e o exibe em diálogo temporário, sem console.log. Guardar recibo sanitizado com installationId/connectionSiteId/revisão; não guardar/enviar código.
- Sem UI, `.request(siteId, 'cloud_assisted', chaveUUID)` exige chave explícita estável; gerar uma vez com crypto.randomUUID, reutilizar após erro e consultar mine antes de reenviar. Não inventar organização/site/câmera nem usar SQL para contornar associação.

Na VM, criar/estender o inventário guiado com os IDs reais de prepare. Uma fonte por instalação, até6 instalações/40GiB e reserva20GiB; mantém as anteriores. Não colocar credenciais no manifesto:

```sh
sudo --preserve-env=SSH_CONNECTION python3 ./prepare-inventory.py
sudo python3 ./cloudctl.py render --spec /root/cloud-inventory.json --output /root/cloud-render
# Revisar manifests, hosts fixados, egress e units antes de aplicar:
sudo python3 ./cloudctl.py apply --spec /root/cloud-inventory.json
```

Hostnames backend padrão: monitoria.cam, www.monitoria.cam, projeto Supabase. Acrescentar somente hosts HTTPS reais e verificados de Storage/redirects. Rejeita IP reservado; sem DNS dentro do namespace, portanto IP/CDN alterado exige repinning aprovado. Não liberar HTTPS geral. O manifesto guiado não muda serviço, firewall ou SSH.

## 6. SSH endurecido e terceira conexão antes do firewall

Na segunda sessão, console ainda disponível:

```sh
sudo --preserve-env=SSH_CONNECTION bash ./secure-host.sh harden monitoriaops --confirmed-second-key-login --confirmed-provider-console
```

Valida política efetiva para root e operador, desliga senha/root/forwarding e recarrega sshd. **Não fechar as sessões antigas.** Abrir nova conexão pela chave, com o mesmo comando PowerShell da etapa4. Nessa conexão nova:

```sh
cd ~/monitoria-cloud-staging
sudo -n true
sudo --preserve-env=SSH_CONNECTION bash ./secure-host.sh confirm-firewall monitoriaops --confirmed-provider-console
# Somente agora autorizar a mudança do firewall por ativação explícita:
sudo python3 /usr/local/lib/monitoria-cloud/write-source.py --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py activate --installation UUID_REAL
```

confirm-firewall exige outra conexão SSH após harden. Só então activate pode mascarar loaders inativos nftables/UFW e aplicar regras próprias; firewall preexistente ativo impede a operação. URL autorizada é digitada no prompt oculto local de write-source: nunca em argv, PowerShell, chat ou backend. Fonte pública única é pinada; o RTMP push Mibo usa seu path de publicação real com manualRtspUrl do Agent1.0.6; o RTSP/RTMP pull conserva /stream0. O Agent ainda está sem pareamento.

## 7. Parear, configurar e homologar

```sh
sudo python3 /usr/local/lib/monitoria-cloud/runtime-ipc.py pair --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/runtime-ipc.py discover --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/verify-installation.py --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py health
```

Pair solicita o código ocultamente. Discover sonda somente o alias lo10.253.0.1 do namespace; catálogo1.0.6 valida /stream0 com vídeo real antes de cadastrar a câmera e iniciar a primeira imagem. Se pair/enrollment ou descoberta falhar, parar e diagnosticar — não trocar versão, remover PoP ou fabricar prontidão. Guardar agentId/cameraId reais; não criar IDs manualmente.

1. Confirmar no Preview primeira imagem/captured_at privada, câmera/perfil corretos e ausência de running antes da confirmação. Cliente conclui Contexto, se pendente; acompanhamento permanece após reload.
2. Medir baseline CPU/RAM/disco/tráfego/filas; verificar health/latest.json e connectivity.json (último em até90s após boot e a cada15min). verify é somente leitura, TLS apenas aos destinos aprovados e IPC sem imprimir token/URL.
3. Reconexão real: interromper somente o acesso/relay desta instalação, sem tocar equipamento/Agent/PDV de produção; retomar e comprovar novo captured_at. Para o teste técnico de relay, parar/iniciar somente `monitoria-cloud-media-UUID_REAL.service`. Restaurar antes de bind. Não desligar câmera usada por outros sistemas.
4. Operador faz bind só depois dos cinco controles comprovados, depois validate. Sem ready vivo/imagem, nenhum teste é liberado. Usuário escolhe24h/1 ou60min/até6 e confirma no fluxo existente; apenas uma câmera cloud por local original está homologável neste piloto.
5. Com plano/entitlement que já permita evidências, gerar movimento controlado, acontecimento, JPEG e vídeo; verificar acesso por organização, horários/tamanho e ausência de duplicação. Não aumentar IA/armazenamento para produzir demonstração artificial. Organização pagante da Dreams Foods não recebe novo trial: usar contexto de homologação autorizado e elegível, sem falsificar identidade/antifraude.
6. Contratação pelo fluxo vigente com autorização correspondente: mesmo cameraId/installationId/Agent/token e imagem após conversão. Nenhuma reinstalação ou novo pareamento.
7. Reboot autorizado depois de salvar evidências: `sudo reboot`. Reconectar por chave e repetir verify/health, captured_at e fila. Não afirmar persistência só pelo enable do systemd.
8. Segunda organização: novo site original/pedido/installationId, novo usuário/namespace/slot/volume, sem tocar a primeira. Negar leitura de arquivos/tokens/evidências e conexão cruzada; ambas devem continuar recebendo imagens. Repetir snapshot de métricas/chamadas de IA/bytes pelo backend autorizado, sem exportar credenciais.

Acontecimento/vídeo, inscrição comercial, reconexão com câmera e isolamento multicliente só contam como homologados após essas provas reais; os testes sintéticos não as substituem.

## 8. Rollback sem perda

```sh
sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py rollback --installation UUID_REAL
```

Para/desabilita somente o target; mantém volume, fila, cofre, fonte, identidade, câmera e assinatura. Para restaurar relay.previous, parar esse target, conferir manifesto/egress, restaurar somente o arquivo local0600 e reativar; nunca imprimir o arquivo. Não executar DROP, reset de trial, unpair ou reinstalação da VM. Para voltar de alteração SSH/firewall, usar console e backups locais revisados, com runtimes cloud parados; não fazer flush ruleset nem restaurar política ampla por SSH. Obter snapshot privado consistente do provedor antes das mudanças de instalação/reboot; ele contém segredos, não anexar ao repositório.

## Evidências a retornar após cada etapa

- Diagnóstico: campos da etapa1/JSON sanitizado, commit e confirmação de console/chave alternativa.
- Preparo: hashes conferidos, etapa executada e erro sanitizado se houver; nunca FILES com qualquer arquivo de segredo acrescentado depois.
- Runtime: installationId, agentId/cameraId, retorno sanitizado de verify, horário UTC, saúde/recursos/filas e resultado da reconexão/reboot.
- Comercial: primeira imagem/captured_at, acontecimento/vídeo autorizado, ready antes/depois e confirmação do usuário, continuidade pós-contratação, contagens de IA/armazenamento e segunda organização isolada.

Não enviar senhas, chave privada, token de pareamento, API/service key, URL credenciada, relay.json, agent.json, ipc.json ou evidência de cliente sem autorização. Se um gate falhar, manter atendimento assistido real e registrar o impedimento; nunca simular conexão.


### Continuar diretamente com a configuração Mibo já homologada na Dreams Foods

O primeiro perfil `push_rtmp` da VPS recebe a porta **444** de fora, somente do IPv4 público de origem autorizado no inventário, e faz DNAT para 1935 dentro da namespace exclusiva. Na câmera Intelbras Mibo, usar a configuração RTMP **Não personalizado** (IP público da DataVirtua e porta 444). O MediaMTX lê o caminho nativo `live/liveStream_..._0_0` inserido **somente no prompt local** do `write-source.py`; o Agent Linux **1.0.6** recebe o mesmo caminho via `manualRtspUrl` local, sem LAN discovery. Não exigir usuário/senha de publicação que o firmware não suporta. O firewall rejeita publishers de outros IPs; outros clientes recebem outras portas.

O `prepare` do banco já retornou `installationId=5f9eb4c2-d720-43b8-a29e-8d022db1d1a1` e `connectionSiteId=5eeab32d-e4ea-48ed-9001-575d81d36a26`. Não gerar novo request nem instalar no local da Dreams Foods. Continuar a partir do inventário/SSH da DataVirtua, sem reaplicar migrations e sem tocar a outra VM. Código de pareamento expira em 15 minutos; gere um novo prepare somente quando o runtime estiver pronto para parear, sem criar nova instalação.
