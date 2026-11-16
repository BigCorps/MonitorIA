# MonitorIA Cloud — RTMP push Intelbras/Mibo: preflight de homologação

**Escopo:** exclusivamente a nova DataVirtua vm-monitoria-cloud-01.vps.datavirtua.com.br. Esta branch não modifica a VM Dreams Foods/Emerson, não ativa portas públicas nem inicia teste/trial.

## Situação apurada

A câmera Intelbras iM3 C no aplicativo Mibo possui a tela Configuração RTMP > Personalizado > URL RTMP. O manual da Intelbras documenta publicação para um serviço externo por URL RTMP completa (com chave de transmissão após o path). O manual diz para manter áudio habilitado para a transmissão funcionar.

- Manual oficial: https://backend.intelbras.com/sites/default/files/2025-02/Mibo%20Smart%20-%20RTMP.pdf
- MediaMTX v1.21.1: https://mediamtx.org/docs/features/rtmp-specific-features
- Autenticação MediaMTX: https://mediamtx.org/docs/features/authentication

**Ponto ainda desconhecido:** não foi provado que a iM3 C/Mibo aceite RTMPS e usuário/senha na URL. O menu de criptografia do dispositivo, se existir, não basta como prova de RTMPS. Não inventar compatibilidade nem permitir RTMP em claro na internet só para fechar a homologação.

## O que esta branch já prepara

O script infra/cloud-assisted/rtmp-push-preflight.py gera JSON em formato aceito pelo parser YAML do MediaMTX, sem iniciar MediaMTX ou tocar no firewall/cloudctl.py.

- **loopback-test:** 127.0.0.1:11935 RTMP, RTSP 127.0.0.1:18554 (somente teste sintético na própria máquina), com publicador autenticado e leitura restrita a loopback. Nenhuma porta pública.
- **staged-rtmps:** modelo de configuração ainda inerte para o namespace isolado, com RTMPS strict em 10.254.slot.2:1937, certificado/chave locais e RTSP interno 10.253.0.1:8554/stream0. Não executar esse modelo como serviço antes de projetar NAT, ingresso, DNS, certificados e firewall externo.
- Apenas um path stream0, somente um publicador autenticado por instalação; APIs, métricas, HLS, WebRTC e gravação contínua ficam desativados.
- Configuração escrita com permissão 0600, sem imprimir URL ou segredo.
- Testes unitários impedem external plain RTMP, publicador anônimo e caminhos extras.

## Comando de inspeção/teste unitário, sem criar serviço

Na branch aprovada, executar python3 -m unittest discover -s infra/cloud-assisted -p test_rtmp_push_preflight.py.

A geração de arquivo exige TTY local para digitar segredo, e não é necessária para rodar os testes. Não passar senha, URL, key, token ou stream em argv/env/chat/logs.

## Gates para a próxima rodada (não executados)

1. Verificar a câmera física iM3 C: áudio habilitado (sem alterar configuração de outros clientes), codificação H.264 e RTMPS funcional com um destino de teste certificado, sem persistir credenciais no navegador.
2. No laboratório isolado, executar o MediaMTX 1.21.1 real recebendo publicação e disponibilizando RTSP local stream0; provar rejeição de credencial inválida e reconexão. Unit tests de configuração não equivalem a essa prova.
3. Escolher hostname controlado e provisionar certificado público válido e renovável. Adicionar DNAT apenas da porta RTMPS externa aprovada para o namespace tenant, regras nft com IP público aprovado e contadores. Bloquear acesso cruzado entre clientes. Nunca abrir 1935 global sem proteção.
4. Com a solicitação verdadeira 906b738b-58e3-49aa-8de8-2016e114e0c2 já em diagnosticando (revisão 1), e após prova da fonte, operador legítimo qualifica rtmp, prepara a instalação e gera pairing com código oculto. Nunca inventar IDs/usar SQL para burlar o fluxo.
5. Na nova VPS, aplicar cloudctl.py com inventário real, endurecer SSH após terceira chave, confirmar firewall, ativar somente a instalação de homologação, testar frame real/estabilidade/reconexão/reboot, verificar Agent/IA/storage/bind/validate. Trial continua explicitamente manual.
6. Só após provas e medição de CPU/RAM/disco/filas discutir aumento das seis instalações limitadas por software e entrada comercial. Sem transcodificação desnecessária ou novos custos de API/armazenamento.

## Se a iM3 C não oferecer RTMPS

Parar o rollout de ingresso público; usar uma alternativa criptografada tecnicamente comprovada e autorizada, ou manter a solicitação em atendimento assistido. Uma URL com token em RTMP sem TLS não é uma garantia equivalente, pois pode expor vídeo e token em trânsito.

## O que NÃO foi feito

Nenhum SSH na DataVirtua foi realizado por esta branch. Nenhum firewall, DNS, TLS público, receiver externo, stream real ou Agent foi ativado; os binários anteriores permanecem somente em staging. As câmeras Dreams Foods/Emerson não foram alteradas.
