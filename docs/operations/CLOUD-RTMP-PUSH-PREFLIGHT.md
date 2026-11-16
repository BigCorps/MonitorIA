# MonitorIA Cloud — RTMP push Intelbras/Mibo: preflight de homologação

**Escopo:** exclusivamente a nova DataVirtua vm-monitoria-cloud-01.vps.datavirtua.com.br. Esta branch não modifica a VM Dreams Foods/Emerson, não ativa portas públicas nem inicia teste/trial.

## Situação apurada

A câmera Intelbras iM3 C no aplicativo Mibo possui a tela Configuração RTMP > Personalizado > URL RTMP. O manual da Intelbras documenta publicação para um serviço externo por URL RTMP completa (com chave de transmissão após o path). O manual diz para manter áudio habilitado para a transmissão funcionar.

- Manual oficial: https://backend.intelbras.com/sites/default/files/2025-02/Mibo%20Smart%20-%20RTMP.pdf
- MediaMTX v1.21.1: https://mediamtx.org/docs/features/rtmp-specific-features
- Autenticação MediaMTX: https://mediamtx.org/docs/features/authentication

**Piloto reaproveitado da Ideal Life/Dreams Foods:** Intelbras iMX C publicou RTMP comum (push) na porta 444 da VM anterior; o receptor MediaMTX isolado aplicou autenticação interna, a regra UFW autorizou somente a origem publica 191.5.125.51 durante o piloto, e o RTSP ficou local para o Agent. O novo servidor e outro, portanto NAO reutilizar o IP de origem, porta privilegiada ou regras existentes. O IP privado 192.168.1.8 da iM3 C nao e o IP publico de origem. A criptografia que aparece no menu Mais e para o cartao SD, NAO habilita RTMPS. Nao exigir RTMPS desta iM3 C para reproduzir o piloto, mas alertar que RTMP sem TLS nao criptografa o video em transito.

## O que esta branch já prepara

O script infra/cloud-assisted/rtmp-push-preflight.py gera JSON em formato aceito pelo parser YAML do MediaMTX, sem iniciar MediaMTX ou tocar no firewall/cloudctl.py.

- **loopback-test:** 127.0.0.1:11935 RTMP, RTSP 127.0.0.1:18554 (somente teste sintético na própria máquina), com publicador autenticado e leitura restrita a loopback. Nenhuma porta pública.
- **staged-ip-allowlisted-rtmp:** replica o comportamento RTMP push da Ideal Life com autenticacao de publicador e IP publico de origem autorizado. Receptor ainda INERTE em 10.254.slot.2:1935, RTSP interno 10.253.0.1:8554/stream0; nao instalar ate existir DNAT, regras de entrada filtradas por IP no host e namespace, isolamento entre tenants e caminho exato de publicacao confirmado no Mibo. Sem TLS: somente piloto controlado, com risco residual de confidencialidade.
- **staged-rtmps:** alternativa futura (opcional) para equipamentos que comprovadamente suportem RTMPS strict, com certificado/chave e RTSP interno. Sem requisito de RTMPS para camera iM3 C do piloto.
- Apenas um path stream0, somente um publicador autenticado por instalação; APIs, métricas, HLS, WebRTC e gravação contínua ficam desativados.
- Configuração escrita com permissão 0600, sem imprimir URL ou segredo.
- Testes unitários impedem external plain RTMP, publicador anônimo e caminhos extras.

## Comando de inspeção/teste unitário, sem criar serviço

Na branch aprovada, executar python3 -m unittest discover -s infra/cloud-assisted -p test_rtmp_push_preflight.py.

A geração de arquivo exige TTY local para digitar segredo, e não é necessária para rodar os testes. Não passar senha, URL, key, token ou stream em argv/env/chat/logs.

## Gates para a próxima rodada (não executados)

1. Microfone/áudio ja confirmado como ativo; preservar criptografia do cartao SD. Identificar o caminho RTMP de publicacao real da iM3 C por teste de compatibilidade Mibo, sem expor dados privados. RTMPS nao e pre-requisito do fluxo validado Ideal Life.
2. No laboratório isolado, executar o MediaMTX 1.21.1 real recebendo publicação e disponibilizando RTSP local stream0; provar rejeição de credencial inválida e reconexão. Unit tests de configuração não equivalem a essa prova.
3. Na nova VPS, gerar entrada dedicada por tenant e regra nft DNAT da porta externa aprovada para a porta RTMP interna 1935 no namespace, com firewall default-deny permitindo apenas o IP PUBLICO DE ORIGEM REAL desta camera, autenticacao interna e sem acesso cruzado. Bloquear outros IPs/portas. Nao usar porta 444 < 1024 no processo sem privilegios. Se houver RTMPS comprovado no futuro, preferir criptografia; IP allowlist nao protege confidencialidade em transito.
4. Com a solicitação verdadeira 906b738b-58e3-49aa-8de8-2016e114e0c2 já em diagnosticando (revisão 1), e após prova da fonte, operador legítimo qualifica rtmp, prepara a instalação e gera pairing com código oculto. Nunca inventar IDs/usar SQL para burlar o fluxo.
5. Na nova VPS, aplicar cloudctl.py com inventário real, endurecer SSH após terceira chave, confirmar firewall, ativar somente a instalação de homologação, testar frame real/estabilidade/reconexão/reboot, verificar Agent/IA/storage/bind/validate. Trial continua explicitamente manual.
6. Só após provas e medição de CPU/RAM/disco/filas discutir aumento das seis instalações limitadas por software e entrada comercial. Sem transcodificação desnecessária ou novos custos de API/armazenamento.

## Limites do mesmo metodo Ideal Life

A regra IP+credenciais restringe quem pode publicar, mas **nao criptografa** video ou credenciais RTMP em transito. O fluxo foi comprovado como piloto controlado no passado, nao homologacao comercial multicliente. Antes de exposicao na nova VPS, avaliar explicitamente o risco para cada local, isolar por origem publica e por instalacao, limitar retencao/trafego e monitorar. Um IP publico pode mudar e exigir atualizacao autorizada da regra. Para clientes que necessitam de confidencialidade de ponta a ponta, usar alternativa de transporte criptografado tecnicamente comprovada, nao RTMP comum.

## O que NÃO foi feito

Nenhum SSH na DataVirtua foi realizado por esta branch. Nenhum firewall, DNS, TLS público, receiver externo, stream real ou Agent foi ativado; os binários anteriores permanecem somente em staging. As câmeras Dreams Foods/Emerson não foram alteradas.

## Ingresso por instalação (preparado no código, não ativado)

A interface de inventário agora aceita `rtmp_push`, endereço IPv4 **público de origem** da rede da câmera (não o IP local 192.168.1.8) e define automaticamente a porta externa `20000 + networkSlot` (primeira instalação: 20001). A porta é encaminhada por nft DNAT a `10.254.<slot>.2:1935` somente para o IPv4 de origem autorizado. A cadeia FORWARD do host e a cadeia INPUT do namespace também fazem correspondência do mesmo IP, destino e porta. O MediaMTX mantém RTSP apenas internamente e autenticação exclusiva do publicador. Nenhuma regra é ativada por `render` ou `apply`; ativação continua condicionada a SSH endurecido, login por chave renovado, firewall aprovado, inventário e credenciais locais. RTMP comum não protege sigilo de vídeo/senha em trânsito: apenas piloto consentido, com risco residual registrado.

Ao gerar a fonte com `write-source.py`, a senha é pedida por TTY oculto. Apenas o usuário público e o **modelo** da URL são exibidos no terminal; o usuário completa a senha diretamente no Mibo, nunca no chat. Compatibilidade do Mibo com `?user=...&pass=...` precisa ser provada na câmera real.

## Homologação 100% remota pelo aplicativo Mibo (requisito obrigatório)

A Intelbras iM3 C está numa rede remota. O usuário **não consegue nem precisa** acessar o Wi-Fi da loja, o roteador ou um computador local. O IPv4 privado 192.168.1.8 exibido no aplicativo NÃO identifica a origem pública de saída. **Não pedir que o usuário procure esse IP; o fluxo atual que exige um IPv4 WAN antes da primeira publicação é insuficiente e não deve ser aplicado à câmera remota.**

Plano de implantação (AINDA NÃO implementado/ativado; bloqueia rollout público):
1. Gerar no operador uma instalação autorizada a partir do pedido já qualificado, com porta dedicada e segredo forte por instalação, usado somente na URL RTMP entregue por canal apropriado ao operador. Não emitir senha/código de pareamento no chat.
2. Implementar ingresso de **matrícula temporária** de curta duração (máximo de 10 minutos) na porta dessa instalação, com firewall default-deny restante, limite de conexões, e autenticação **antes** de aceitar publicação. Sem RTMP anônimo, sem cross-tenant, sem portas abertas permanentemente a origem arbitrária.
3. Usar o campo IP de origem de uma **autenticação de publicação efetivamente bem-sucedida**, por exemplo via callback HTTP interno autenticado do MediaMTX, para validar e registrar o IPv4 público real da câmera. Nunca confiar em cabeçalho de IP enviado pelo cliente ou em endereço privado do print. Exigir vídeo H.264 real da fonte antes de concluir matrícula.
4. Ao detectar o primeiro publicador válido, **fechar imediatamente** a admissão geral e aplicar/persistir a allowlist desse IP real somente para essa instalação. Se 10 minutos expirarem sem conexão válida, fechar a porta e manter o pedido em atendimento sem câmera vinculada. Um falso publisher não pode reivindicar o IP sem a credencial da instalação.
5. Verificar que, após reconexão, apenas o IP registrado publica; mudanças de IP público exigem **nova matrícula assistida** por janela limitada, controlada por operador, sem acesso à loja. Testar reboot/firewall, expiração e duas organizações em paralelo.
6. O usuário remoto apenas acessa **Mibo Smart → RTMP → Personalizado**, cola a URL fornecida após preparo da entrada e salva. Não precisa descobrir IP WAN, tocar no roteador ou instalar Agent local.
7. O RTMP sem TLS continua **sem confidencialidade em trânsito**, inclusive o segredo de autenticação. Registrar risco residual e obter autorização para piloto controlado; preferir RTMPS ou transporte criptografado para uso geral quando homologado pelo equipamento.

**Estado atual:** o prepare-inventory.py, cloudctl.py e rtmp-push-preflight.py da PR #153 aceitam exclusivamente IPv4 de origem previamente aprovado. Assim, **não executar prepare-inventory/activate para essa iM3 C até a matrícula remota acima estar implementada e validada.** Os testes sintéticos anteriores provam a pilha de vídeo, mas NÃO a matrícula automática nem o bloqueio após a janela de 10 minutos.
