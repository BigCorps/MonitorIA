# Consolidação dos Agents

As candidatas usam o Core 1.0.3 com a base de manutenção 1.0.6. As edições Windows 24/7, Microsoft Store e Linux usam a entrada `agent/src/index-v107.ts`. O Android reaproveita o runtime da PR #195 e usa identidades distintas para instalações convencionais e fiscais.

| Canal | Candidata | Instalação e atualização |
| --- | --- | --- |
| Windows 24/7 | 1.0.7 | `installer/monitoria-service-v107.iss` conserva AppId, serviço e ProgramData. O pacote mantém Core Bun e alternativa Node 22 para PCs sem AVX. |
| Microsoft Store | 1.0.7 | `installer/monitoria-store-v107.iss` conserva AppId, instalação por usuário e consentimento de inicialização. A edição Desktop usa a sessão do usuário. |
| Linux x64 e ARM64 | 1.0.7 | Extraia o tar da arquitetura e execute `sudo ./install.sh`. Em atualização, preserve `/var/lib/monitoria` e deixe o código em branco. O instalador verifica o IPC e restaura os binários anteriores se o novo serviço falhar. |
| Android convencional | 0.3.0, código 1 | `cam.monitoria.agent`, Android 13 ou superior, assinatura persistente própria. Compatibilidade de decodificação depende do equipamento. |
| Android PDV | 0.2.21-private, código 23 | `cam.monitoria.agent.privatepilot`. Atualize por cima com o certificado original. Vídeos e retomada após reinício exigem consentimento para a nova versão. |

## Conectar câmeras

Em Windows e Linux, a descoberta ONVIF e a configuração manual RTSP continuam no Core. Para RTMP/RTMPS de reprodução, use `monitoria-agent camera --id ID_DA_CAMERA` e informe o endereço no prompt protegido. RTMPS exige domínio DNS compatível com o certificado e uma cadeia confiável. O Core rejeita endereços RTMPS numéricos porque o FFmpeg distribuído não verificou a correspondência do certificado com o IP no teste. O Core valida uma imagem decodificada antes de gravar a fonte no cofre. O servidor continua controlando plano, agenda, regiões, imagens e clipes.

No Android convencional, cadastre de uma a duas câmeras no painel do local antes de parear. Use um código temporário gerado pelo painel Standard ou VIP. Por segurança, esse pareamento exige um local sem Agent ativo ou autorização privada de piloto. Teste a imagem por RTSP/ONVIF, por RTMP publicado pela câmera ou com um endereço de reprodução H.264. O Android convencional aceita RTMP pull em IPv4 privado e RTMPS pull por DNS com certificado confiável e correspondente. Para autenticação por token na reprodução, use a query do endereço informado pelo fornecedor. Confirme o cadastro para que a primeira imagem chegue ao painel. Conclua a ativação no painel e inicie o monitoramento com a permissão de notificação. A opção de vídeos segue a autorização do plano e a capacidade de codificação do equipamento.

O Android PDV preserva a autorização de projeto e os vínculos fiscais existentes. Em uma câmera autorizada para os dois modos, o mesmo decodificador alimenta a captura comum e a fiscal. A fila fiscal tem teto próprio de 48 MiB dentro do limite local de 128 MiB. Na saturação, novos quadros fiscais cedem espaço ao fluxo comum. A captura comum conserva a agenda, a configuração e os direitos do plano. Os envios fiscais usam um executor separado e as políticas de admissão existentes. A suspensão fiscal preserva a captura comum quando os direitos da câmera seguem válidos.

## Câmera publicando RTMP no Windows ou Linux

A ponte MediaMTX 1.21.1 é opcional e compartilha o Core de captura. Ela inicia quando existe uma configuração local e o serviço recebe escopo autorizado. A porta RTMP usa uma interface IPv4 privada específica, com IP, usuário e senha de publicação por câmera. O RTSP de saída usa TCP em loopback e credenciais próprias por câmera. O Core encerra a ponte se perder o escopo de instalação. Sem renovação de configuração, a autorização da ponte expira em cinco minutos.

Gere duas senhas independentes e aleatórias por câmera, com pelo menos 24 bytes de entropia. Configure a câmera com o usuário `publish-UUID` e o destino `rtmp://IP_DO_RECEPTOR:1935/live/UUID`, usando os campos de credenciais próprios do equipamento. O modelo precisa suportar autenticação RTMP compatível. No firewall do equipamento, autorize a porta de publicação somente para os IPs fixos das câmeras, na rede privada. Reserve esses endereços no roteador para reconexão após reinício.

Salve `rtmp-publishers.json` na pasta de dados da edição instalada. Use modo `0600` no Linux e ACL restrita ao serviço ou usuário proprietário no Windows. Os dois hashes são SHA-256 codificados em Base64. Para gerar o hash em shell sem deixar a senha em histórico, use uma leitura oculta e envie o valor ao OpenSSL via entrada padrão.

```json
{
  "bindAddress": "192.168.1.33",
  "publishPort": 1935,
  "readPort": 8554,
  "publishers": [
    {
      "cameraId": "11111111-1111-4111-8111-111111111111",
      "address": "192.168.1.34",
      "publishPasswordSha256": "<sha256-base64-publicacao>",
      "readPasswordSha256": "<sha256-base64-leitura>"
    }
  ]
}
```

Reinicie o serviço após editar a configuração. Com a câmera publicando, use o comando protegido de configuração de câmera e informe `rtsp://read-UUID:SENHA_DE_LEITURA@127.0.0.1:8554/live/UUID`. A ponte repassa o fluxo sem transcodificar e a configuração desabilita gravação, HLS, API, métricas e outros listeners. Esta receita usa RTMP claro em rede privada. RTMPS de recepção, RTMP/RTMPS pull no APK PDV e protocolos P2P proprietários ficam fora da candidata.

## Empacotar e assinar

- Linux usa Bun 1.3.14 e `packaging/linux/package-v107.sh` em checkout limpo. Informe arquitetura, tar oficial 1.0.6 da arquitetura, tar upstream MediaMTX 1.21.1 e pasta de saída. O script confere os hashes dos insumos, compila o Core e gera tar com ordem, mtime e UID/GID fixos. O manifesto interno registra o SHA da fonte e do Core. A distribuição exige o manifesto externo assinado pela chave Ed25519 da MonitorIA.
- Windows usa a compilação Bun e o fallback ESM em Node 22 produzidos de um único SHA. Reuse os hosts nativos assinados, FFmpeg/FFprobe, Inno Setup e eSigner da release 1.0.6. Antes de assinar, confirme o arquivo de origem MediaMTX Windows 1.21.1 contra SHA-256 `faa97974861eb75a68b5aa326c78e7e7a6f670b5ef191bace78e715130381f23`. A assinatura Authenticode do fornecedor pode ser adicionada sem mudar o hash da imagem executável fixado pelo Core. Valide Authenticode, cadeia e timestamp no Windows. Para Store, teste instalação silenciosa, consentimento e execução na sessão do usuário antes de enviar ao Partner Center.
- Android use JDK 17, Gradle 8.13, SDK 36 e Build Tools 35.0.0. Execute `./gradlew -PmonitoriaAndroidChannel=conventional testDebugUnitTest lintDebug assembleRelease` ou selecione `pdv` para o piloto. Preserve separadamente os APKs e verifique insumos do lockfile. O canal convencional lê chaves com prefixo `MONITORIA_ANDROID_CONVENTIONAL_` e o PDV mantém as existentes com prefixo `MONITORIA_ANDROID_`. Com o fingerprint persistente do canal em `EXPECTED_CERT_SHA256`, execute `python3 tools/verify-release.py CAMINHO_APK` de `android-agent`, usando `MONITORIA_ANDROID_RELEASE_CHANNEL=conventional` para o canal convencional. O verificador exige APK release, pacote exato e assinaturas v2/v3 do certificado esperado.

### Campanha assinada

O workflow existente `release-agent-v106-store-prep.yml` encaminha o despacho manual da branch `codex/agent-multiplatform-consolidation` à campanha `release-agent-v107-draft.yml`. Os demais refs continuam usando a configuração legada. Selecione a branch e confira o SHA antes de executar. Os jobs usam as credenciais de assinatura já provisionadas. O manifesto usa a chave Ed25519 e a fingerprint oficiais. O Android PDV usa o ambiente protegido `android-private-signing`. O convencional usa `android-conventional-signing` e sua própria identidade persistente.

Cada grupo salva somente arquivos assinados em rascunho privado de `BigCorps/MonitorIA`, com tag `rc-v107-<sha>-<canal>`. Os jobs conferem digest após o upload e independem da cota de artifacts. A homologação exige atualização nativa sobre o baseline, execução de RTSP/ONVIF e RTMP em rede isolada, perda e retorno de rede, renovação, entrega de imagem e MP4 e avaliação térmica. No SK210, use um equipamento reservado, confirmando as vendas de ambos os terminais com a captura comum ativa. A submissão ao Partner Center e a publicação nos canais de clientes permanecem sujeitas às aprovações próprias.

## Ativação e rollback

O Android convencional depende da migration aditiva `20261123001757_android_conventional_agent.sql` e de `MONITORIA_ANDROID_CONVENTIONAL_ENABLED=true`. A alteração deve ser homologada fora da produção antes da aprovação para aplicar a migration ou alterar a configuração. O piloto continua com sua autorização técnica, que pode vencer em data diferente da assinatura. A configuração informa ao APK o vencimento técnico para impedir que uma autorização em cache ultrapasse esse prazo. Após uma renovação comercial, o APK volta a consultar o servidor, abre uma nova sessão de captura quando necessário e retoma com o pareamento existente se a autorização técnica seguir válida. Se o piloto também estiver tecnicamente vencido, renove a autorização vigente sem alterar sua identidade. Após a recuperação, confira heartbeat, captura real, fila e entrega de evidência.

Os downloads atuais continuam disponíveis para rollback. No Windows, use o instalador anterior da mesma edição. No Linux, faça a troca de binários mantendo usuário, unit e pasta de dados. Uma versão Android com versionCode inferior normalmente exige uma decisão supervisionada sobre downgrade e exportação de pendências. Preserve o aplicativo instalado e suas evidências.

- [Downloads Windows 24/7 e Linux 1.0.6](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/agent-v1.0.6)
- [Windows compat1 para CPUs antigas](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/agent-v1.0.6-windows-compat1)
- [Publicação Microsoft Store](https://apps.microsoft.com/detail/XPDC2BLXQ99DTG)
- [Prévia privada Android PDV code22 e evidências históricas](https://github.com/BigCorps/MonitorIA/pull/195)
