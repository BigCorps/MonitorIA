# MonitorIA Cloud P2 — RTSP Pull seguro (em desenvolvimento)

## Base P1 preservada
RTMP Push funciona em produção e não muda. Nenhum endpoint, segredo, firewall, tenant, volume ou runtime da DataVirtua será modificado até homologação do P2. O RTSP deve provisionar **uma nova instalação**, sem reutilizar a do Mercado Teste, Potengi ou Emerson.

## Transporte de credenciais
- O operador autenticado poderá inserir URL RTSP, caminho e credenciais em página HTTPS privada; nunca no chat.
- O backend faz verificação sintática em `rtsp-source-seal.ts`, cifra a URL com AES-256-GCM derivado do segredo do provisionador, nonce aleatório e AAD ligado a job+request. O banco guardará **somente ciphertext e campos necessários para controle**.
- A VM, após verificar HMAC/assinatura, deverá decifrar e validar novamente a URL, resolver o DNS para **um IPv4 público único**, piná-lo, e abrir somente esse IP/porta no namespace do novo cliente. Negar RFC1918, loopback, CGNAT, metadata/IPv6 e DNS misto/rebinding. Não registrar URL, usuário, senha nem subprocess stderr.
- `write-source.py` já fornece `pinned_url` e `media_config` para o modo pull, mas hoje exige entrada local de segredo. A próxima etapa deve ligar a credencial cifrada a uma operação fechada `provision_rtsp_pull` no protocolo assinado, RPC e daemon.
- Não integrar o formulário nem ativar a operação até a VM estar com o daemon compatível, sem alterar o processo RTMP em produção.

## Critérios do teste real
1. Homologar sem câmera com testes de SSRF, cifragem, adulteração, vínculo AAD, assinatura, e reenvio.
2. Provisionar novo tenant isolado com IP público autorizado/porta 554 ou 8554; confirmar acesso ao vídeo H.264.
3. Verificar RTSP TCP por MediaMTX -> RTSP interno -> Agent e idêntica quantidade de câmera no banco.
4. Conferir imagem, acontecimentos, clipes e reconexão sem degradação da VM/tenants existentes.
5. Confirmar trial (24h), vínculo e adicional VM (R$ 39,90/câmera) nos mesmos fluxos já homologados.

**Não há confirmação de cobertura RTSP P2 até concluir o passo 4 com câmera real.**
