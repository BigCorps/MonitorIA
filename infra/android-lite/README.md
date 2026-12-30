# Entrada Android Lite na VM da MonitorIA

Piloto desativado até o provisionamento e a homologação. Cada processo atende uma instalação autorizada. O Android recebe o vídeo do DVR na loja e publica somente a faixa de vídeo via TLS. A VM entrega RTP ao Agent Linux no mesmo namespace. O Agent existente continua responsável pela captura e pelos envios privados à Rubi. Nenhum arquivo de vídeo, imagem, áudio ou senha de DVR passa pela API deste receptor. Não há transcodificação, gravação ou fila de recuperação no receptor.

A entrada ML1 existe porque o MediaMTX aceito no piloto cloud atual não termina o protocolo autenticado do Android. Reutilizamos o isolamento, o controle local do Agent e sua validação de imagem. As regras de venda, cancelamento, visitas e evidências permanecem no fluxo da Rubi. Uma interrupção neste trecho pode deixar parte de uma visita sem imagem. Uma divergência exige revisão.

## Antes do acesso remoto ao caixa

Executar o [diagnóstico de capacidade e versão](PREFLIGHT.md) antes de reservar disco. O receptor de vídeo simples mantém o volume original. Para uma visita com caixa e entrada, usar a configuração adicional abaixo desde o primeiro provisionamento. O valor de exemplo supõe duas câmeras limitadas a 512 kbps cada.

```json
{
  "storageGiB": 44,
  "liteVisit": {"kbps": [512, 512]}
}
```

Esse estado permite o pareamento e impede o recebimento de vídeo. A instalação exige que o executável aprovado contenha suporte ao diário. Se a checagem falhar, manter a instalação parada até homologar e fixar um binário compatível. Nunca alterar o hash para aceitar o binário local. Se as duas câmeras já estiverem cadastradas, informar também `checkout` e `entrance` em `liteVisit` com seus UUIDs reais desde o início.

Quando os IDs forem conhecidos apenas após o pareamento, parar só o serviço `monitoria-cloud-agent-<namespace>.service` dessa instalação. Acrescentar os dois UUIDs no objeto `liteVisit`, mantendo os demais campos intactos. Revisar a renderização e aplicar pelo procedimento aprovado. Essa transição ocorre uma única vez. O Agent recebe exatamente os dois IDs no ambiente. O receptor exige que os dois constem na configuração privada. As taxas devem cobrir os dois fluxos selecionados e ser reavaliadas antes de elevar a qualidade. A reserva não ativa o arquivo de 30 horas. É preciso validar sua localização, sua duração e a coleta de cada câmera antes do uso fiscal.


1. Identificar a organização, a unidade e **os IDs das câmeras já atribuídas ao Agent** no backend. O ID da instalação Lite é independente do UUID do namespace da VM. Reservar portas e canal por câmera (até quatro canais autorizados entre 1 e 8 por instalação), por exemplo canal 1 para caixa e 5 para entrada, conforme autorização e ângulos verificados. Não inferir o ponto de venda pela ordem das câmeras. Começar pelo canal 1.
2. Usar Linux, Python 3.11+, systemd com `LoadCredential` e namespace `mc-<namespaceId>` dedicado ao piloto e ao Agent pareado. Seguir o [isolamento da VM](../../docs/operations/CLOUD-ASSISTED-VPS-RUNBOOK.md). O perfil `push_android_lite` representa uma fonte multiplexada de uma única unidade e admite de 1 a 4 canais nos IDs de câmera da mesma organização, unidade e Agent, conferidos pela API em cada autorização. O inventário do host permanece sem segredos ou IDs de câmeras individuais. Não converter instalação legada.
3. Conferir alias `10.253.0.1/32` em `lo`, usado porque o Agent exige IPv4 privado. Cada leitor usa apenas `rtsp://10.253.0.1:<porta>/stream0`, com `SO_BINDTODEVICE=lo`. Não encaminhar essas portas externamente. O acesso local é restrito pela namespace. Não permitir outros aplicativos ou usuários nessa rede. Fechar o tráfego lateral com nftables.
4. Usar o nome DNS de `MONITORIA_LITE_GATEWAY_HOST` sob `monitoria.cam` com certificado confiável pelo Android e uma porta TCP pública exclusiva para TLS bruto. Usar DNS sem proxy HTTP. No firewall da VM limitar novas conexões e concorrência, fazer DNAT exclusivamente dessa porta para o IPv4 da veth e porta TLS do receptor, restringir encaminhamento e liberar só essa entrada na namespace. Permitir retorno estabelecido e HTTPS para `monitoria.cam` na lista de destinos já aprovada, com resolução de nome no arquivo de hosts isolado. Não abrir portas no roteador da loja. O gerador cria o DNAT e filtra a entrada apenas no perfil explícito, com taxa de 30 conexões novas por minuto e pico de oito. O domínio e o firewall externo do provedor ficam sob responsabilidade do operador. Validar as regras em laboratório antes da ativação e testar bloqueio cruzado entre instalações.
5. Instalar `gateway.py`, `relay_rtsp.py` e `bind_camera.py` em `/opt/monitoria-lite`, apenas graváveis por root. Colocar o modelo `monitoria-lite@.service` também em `/opt/monitoria-lite`. O gerador produz a unit concreta para cada UUID com validação de slot e porta antes de iniciar. Usar a mesma revisão de cloudctl.py na VM e no provisionador. A unit pressupõe a rede e os arquivos hosts/resolv.conf já preparados pelo operador. Necessita de uma porta livre para cada leitor. O serviço falha se a rede, os certificados ou o vínculo à interface faltarem.

## Inventário e pareamento

Acrescentar uma **nova** linha ao inventário agregado preservando todas as existentes. Usar UUIDs reais de namespace, organização e fonte, slot livre, armazenamento aprovado e a lista atual de hosts permitidos incluindo `monitoria.cam`. No exemplo abaixo aparecem apenas os campos específicos da linha. A porta de entrada da VM é a mesma na veth, no backend e na configuração privada, entre 21000 e 21999 e sem colisão com o RTMP.

```json
{
  "agentRuntime": "cloud-ordinary-976ec26b",
  "sources": [{
    "sourceId": "<uuid-da-fonte-multiplexada>",
    "protocol": "ml1",
    "ingestMode": "push_android_lite",
    "ingressPort": 21023
  }]
}
```

1. Validar o hash fixado do runtime e preparar FFmpeg/FFprobe oficiais do diretório 1.0.6 com o procedimento existente. O executável usado é `cloud-ordinary-976ec26b`. O vínculo usa o comando IPC `camera.set-rtsp` por ID explícito, evitando depender da busca manual substituída pelo runtime Linux em `agent/src/v102/service-runtime.ts`.
2. Simular em diretório vazio com `python3 cloudctl.py render --spec INVENTARIO --output DIRETORIO`. Revisar diff, verificar nftables e units em laboratório. Após aprovação operacional seguir as proteções de SSH, firewall e `apply` do runbook cloud. Não usar o provisionamento automático de links RTMP para esta linha.
3. Após autorização executar `cloudctl.py prepare-lite-pair --installation "$NS"` no host aprovado. Inicia a rede e o Agent sem subir o receptor. Parear pela ferramenta existente `runtime-ipc.py pair --installation "$NS"`. Selecionar o Agent da unidade, atribuir as câmeras e emitir a chave Lite pelo backend. A ativação final é separada. O UUID do namespace é o campo `installationId` do inventário cloud. O UUID da instalação Lite vem da chave emitida no backend.

## Configuração privada da VM

Diretório `/etc/monitoria-lite/<namespaceId>/` de root, modo 0700, contendo `gateway.json`, `fullchain.pem` e `privkey.pem` como arquivos regulares de root em 0600. O systemd entrega cópias privadas ao usuário dinâmico do serviço. Exemplo deliberadamente incompleto para uma veth do slot 23, com portas de leitura diferentes da porta padrão do MediaMTX.

```json
{
  "namespaceId": "<uuid-da-rede-isolada>",
  "installationId": "<uuid-da-instalacao-lite>",
  "tokenSha256": "<sha256-hex-do-token>",
  "bind": "10.254.23.2",
  "port": 21023,
  "channels": {
    "1": {"cameraId": "<uuid-da-camera-do-caixa>", "port": 18554},
    "5": {"cameraId": "<uuid-da-camera-da-entrada>", "port": 18555}
  }
}
```

Usar UUIDs minúsculos. O hash é SHA-256 hexadecimal minúsculo dos 43 caracteres ASCII da parte secreta da chave, sem UUID, ponto ou quebra de linha. Não passar chaves em argumentos, histórico, chat, logs ou URLs. A senha de visualização do DVR deve ser inserida somente no aplicativo local. Manter `MONITORIA_ANDROID_LITE_ENABLED` desativada até o backend e a infraestrutura serem liberados. A porta pública precisa coincidir com `gateway_port` da instalação.

O receptor confere o hash e valida instalação, canal e câmera pela rota HTTPS `POST /api/agent/lite` antes de liberar a publicação. Autoriza somente após resposta afirmativa. Revalida a cada 60 segundos por canal ativo, até 1.440 revalidações diárias por canal estável. Recusa explícita encerra a conexão assim que recebida. Falha transitória permite até 120 segundos desde a última autorização, com nova tentativa a cada 15 segundos. Para corte imediato, parar o serviço na VM. O token de instalação transita em memória durante a sessão e é enviado apenas ao backend fixo da MonitorIA.

## Ativação após autorização

Substituir `NS` pelo UUID do namespace. Conferir o nome da unit de rede, o firewall e a configuração privada antes de iniciar. Executar em terminal administrativo da VM.

```bash
NS='<uuid-da-rede-isolada>'
/usr/local/lib/monitoria-cloud/cloudctl.py activate --installation "$NS"
systemctl is-active "monitoria-lite@$NS.service"
ip netns exec "mc-$NS" ss -lnt
```

Com o Android conectado e a câmera provisionada, testar a imagem com `check`. Confirmar a associação e usar `apply` uma única vez para salvá-la. Cada execução valida uma amostra de luminosidade com o FFmpeg do Agent, em memória. Executar um canal por vez, sem outras alterações simultâneas no Agent. Não usar o comando de descoberta automática que escolhe o primeiro ID livre.

```bash
ip netns exec "mc-$NS" /usr/bin/python3 -sEB /opt/monitoria-lite/bind_camera.py "$NS" 1 check
ip netns exec "mc-$NS" /usr/bin/python3 -sEB /opt/monitoria-lite/bind_camera.py "$NS" 1 apply
```

O utilitário segue a identidade local do provisionador, abandona privilégios antes de ler IPC, recusa câmera desconhecida ou já configurada e exige o ID e a porta exatos. Confere se o Agent persistiu o vínculo. Confirmar imagem, continuidade, ID da unidade e câmera, material privado e associação de uma visita com e sem venda na Rubi. Só depois validar os demais canais. Registro de pacotes por si só não comprova imagem utilizável ou análise. A ativação habilita o target do cliente. Homologar reinício e retomada. Reiniciar a unit depois de renovar o certificado ou trocar a chave. Suspender o envio e a análise do piloto se houver impacto no caixa.

## Limites e operação

- Conexão TLS 1.2 ou superior. A primeira linha é `ML1 <installationId> <token> <canal>\n`. Após `OK\n`, chega um tamanho de quatro bytes em ordem de rede e SDP de até 8.192 bytes, vídeo H.264 ou H.265. Seguem pacotes intercalados nos índices 0 (RTP) e 1 (relatório RTCP). Sem requisições de controle da VM ao DVR.
- A sessão se torna legível depois de duas marcas de tempo RTP distintas. Sem mudança por 20 segundos, o receptor fecha o fluxo. Máximo de quatro leitores simultâneos por canal. Leitores com mais de 256 KiB na fila de saída do asyncio são desconectados. Há buffers adicionais no sistema operacional.
- Para reverter, revogar a instalação no backend, executar `cloudctl.py rollback --installation "$NS"` e confirmar que o serviço e o Agent da instalação pararam, retirar somente a nova regra de entrada da VM, remover o vínculo do piloto pelo procedimento autorizado do Agent e recolher segredos conforme a política de retenção. Preservar outros serviços e evidências. Não executar `unpair` global.
- Testes locais com `python3 -B -m unittest -v` nesta pasta. Exigem Linux, OpenSSL, JDK 17 ou 21 para validar o Uplink Java e FFmpeg com libx264 e libx265 para a mídia sintética. A prova Java usa uma resolução local temporária e um certificado descartável sem acessar a internet. Exercitam TLS em loopback, RTSP/TCP, decodificação, isolamento por canal, revogação e vínculo simulado. A rede do cliente, consumo real de RAM, recuperação após reinício do PDV e conciliação no painel exigem validação do piloto.
