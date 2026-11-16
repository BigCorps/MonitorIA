# MonitorIA Cloud — Intelbras/Mibo 100% remota (Agent Linux 1.0.6)

**Estado:** PR #153 em rascunho. Código não instalado na nova VPS DataVirtua; nenhum receptor público foi ativado e não há câmera pareada. Solicitação qualificada RTMP, revisão 2.

## Objetivo

Conectar a iM3 C do cliente somente pelo aplicativo Mibo Smart, sem acessar o mesmo Wi-Fi, o roteador ou qualquer computador da loja. O IP 192.168.1.8 exibido no Mibo é privado e NÃO deve ser pedido ao usuário como se fosse o IP público.

## Arquitetura desenvolvida na branch

- Agent Linux oficial 1.0.6; MediaMTX 1.21.1 por instalação; até seis instalações inicialmente.
- Protocolo de inventário rtmp_push_remote, com address=pending e porta exclusiva 20000 + networkSlot. Cada cliente tem usuário/namespace/volume/segredo próprios.
- O DNAT por porta existe no renderizador, mas o firewall default-deny não aceita publicação até o operador abrir uma janela de 600s. O elemento temporário do nftables vence automaticamente e nunca é restaurado após reboot.
- MediaMTX valida publish por authMethod=http com autenticador em localhost:18483 dentro do namespace da instalação. Usuário e senha forte, protocolo rtmp e path stream0 obrigatórios. O primeiro IPv4 público validado vira candidato, sem confiar em IP digitado. Publicações de outra origem são negadas. O callback retorna expireAt durante a matrícula, mas o teste funcional com o MediaMTX 1.21.1 observou que uma sessão RTMP pode permanecer ativa após esse prazo. **A aplicação obrigatória do limite temporal acontece no nftables:** o encaminhamento de pacotes de ENTRADA para cada receptor remoto, inclusive conexões conntrack ESTABLISHED, atravessa o gate da instalação ANTES da regra geral de established; o set remote_enroll vence automaticamente e o set remote_pinned só libera o IP da publicação validada. O CI testa tráfego TCP real entre três network namespaces isolados para comprovar expiração e reconexão.
- Serviço autenticador usa UID separado do Agent, sem capabilities e sem acesso ao estado de outros clientes. Não há RTSP externo, HLS, WebRTC ou gravação contínua adicional.
- O operador usa remote-rtmp-controller.py open apenas após SSH endurecido, firewall aprovado e serviços isolados ativos. O comando pin verifica vídeo H.264 real no RTSP interno e usa o IP registrado no autenticador. Fecha a matrícula geral, fixa o IP para a instalação e salva recibo root-only para restauração após reboot.
- A senha é inserida somente no terminal autorizado e oculto; nunca em mensagens, linha de comando, URL de API ou registro. O template da URL Mibo é mostrado sem senha.

## Portões obrigatórios antes do primeiro piloto

1. Validar CI completo, sintaxe de nftables, systemd Ubuntu 22.04 e prova de encerramento do stream pelo expireAt. Testes sintéticos não substituem homologação física.
2. Confirmar console DataVirtua, snapshot, acesso SSH por chave e host/recursos; preparar bundle novo da PR. O pacote antigo 0ab8597 já está preparado na VPS e não deve ser removido.
3. Obter installationId e código de pareamento temporário apenas pelo operador autorizado no momento necessário; não inventar IDs.
4. Preparar inventário sem IP público da loja; render/apply, auditoria do firewall fechado, configuração de fonte e autenticador por instalação. Endurecer SSH em sessão separada e confirmar nova sessão antes do firewall.
5. Ativar somente a instalação isolada do piloto, inicialmente sem acesso público. O operador abre janela por dez minutos; o usuário remoto cola URL RTMP no Mibo e salva; o operador comprova H.264 real e executa pin. Código RTMP privado fica somente no dispositivo/operador.
6. Parear Agent 1.0.6, capturar primeira imagem e acontecimento reais, reconectar, verificar fila e custo de IA/armazenamento, testar reboot e segunda organização. Trial não inicia automaticamente.

## Limites

RTMP comum não criptografa vídeo ou credenciais no trânsito. Senha forte, IP fixado e janela curta reduzem riscos mas não são equivalentes a TLS/VPN. Utilizar somente em piloto consentido com risco comunicado; para operação geral, homologar transporte criptografado compatível. Ainda não foi comprovado que o Mibo aceite os parâmetros user/pass na URL RTMP; se não aceitar, parar, não remover a autenticação.

Se o IP público da loja mudar, uma nova matrícula assistida será necessária; a rotação de credencial e a abertura controlada ainda dependem de implementação/revisão. A conexão P2P fechada de outros fabricantes não está homologada. Não alterar a VM Dreams Foods/Emerson ou publicar automaticamente na main.

## Evidências de CI (sem conexão com DataVirtua)

- Validação no pacote MediaMTX 1.21.1: RTMP autenticado por HTTP, H.264 por RTSP interno, IP público do publicador observado após senha válida.
- Validação no nftables Linux: ingressos iniciam fechados; elemento de matrícula temporária expira; **pacotes de uma conexão TCP já estabelecida são bloqueados** após a expiração; o publicador pinado pode reconectar e outro IPv4 permanece bloqueado; retorno NAT preservado.
- Validação do Agent oficial Linux 1.0.6 e regras nft sem alterar servidor real. Ainda falta o teste físico de publicação da Intelbras iM3 C e teste operacional na DataVirtua.
