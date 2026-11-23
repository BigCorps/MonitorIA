# Android SK210 — teste local de câmera antes de recorrer à VM (0.2.4-private/code6)

**Estado:** código em branch; não substitui a VM nem libera produção. A versão assinada
deve usar o mesmo certificado/pacote, aumentar versionCode e preservar Vault/fila.
Não desinstale o APK anterior. Nenhuma senha ou URL autenticada deve ir para GitHub,
prints, logs ou backend.

## Objetivo e limites

- Usar o SK210 na mesma LAN da câmera, sem computador intermediário.
- Selecionar dispositivo descoberto por ONVIF/resposta RTSP, ou informar o IP e porta locais.
  Uma porta TCP aberta isoladamente não significa câmera.
- Informar usuário e chave de acesso **no próprio equipamento**. O teste abre o vídeo
  com Media3/ExoPlayer (Basic/Digest), mostra um quadro real H.264 decodificado.
  A verificação de rede sem chave permanece separada e **não** prova autenticação.
- Tentar o endereço exato, perfis Intelbras principal/leve, perfis alternativos de
  fabricantes, gravadores e duas rotas de transporte (TCP e fallback UDP→TCP),
  **somente no IP/porta selecionados**, com limites de tempo/tentativas.
- Usar a interface Wi-Fi/Ethernet que pertence à sub-rede RFC1918 escolhida,
  proibindo troca de IP/porta por redirecionamento e qualquer envio para Internet.
- O teste não vincula camera_id fiscal, não cria eventos/vendas, não grava vídeo,
  não usa IA paga e não altera filas, configurações do servidor ou VM.
- Sucesso é a primeira imagem de fato decodificada, exibida para confirmação humana.
  Só depois de tocar em **Usar endereço** ele fica elegível ao botão **Salvar**.
  O armazenamento existente continua protegido pelo Vault Android.

## Roteiro de homologação no estabelecimento

1. Conferir o SK210 (mesma LAN; nenhuma restrição de rede/MDM/energia que bloqueie o vídeo),
   versão do APK e certificado preservado. Não alterar o Agent Linux da Dreams nem o Emerson.
2. Abrir o APK, buscar câmeras e selecionar o endereço local da **Prateleiras – Ideal Life**
   (192.168.0.2, porta 554). A câmera de testes **não é a câmera fiscal**.
3. Informar no próprio Android o usuário e a chave atual da câmera, sem publicar dados.
   Tocar em **Testar imagem real (sem salvar)**. Não usar o resultado da verificação sem chave
   para afirmar que a senha falhou.
4. Se não houver imagem, tocar em **Tentar outros caminhos e transmissão (sem salvar)**,
   aguardar o resultado final e anotar apenas o status sanitizado, não o endereço com chave.
   Se a porta real não for 554, alterar o endereço manual e repetir apenas no IP autorizado.
5. Se aparecer a prateleira, confirmar visualmente a imagem e selecionar
   **Usar endereço**. Isso **não** salva nem inicia monitoramento fiscal.
6. Solicitar que a Dreams Foods reative a câmera **CAIXA – Ideal Life** no aplicativo
   Intelbras e confirme seu IP atual e chave no local. Repetir a prévia **sem salvá-la
   na câmera fiscal** antes da aprovação da troca.
7. A migração VM→Android exige separadamente: gate de autorização,
   câmera certa, mesma camera_id existente, captura contínua no SK210, vídeo MP4
   de venda/acontecimentos efetivamente conferido, conciliação dos terminais,
   ausência de duplicação, fila zero/rollback da Dreams e Emerson intacto.

## Saídas e decisões

- **Imagem decodificada no SK210:** acesso local tecnicamente possível; confirmar
  câmera fiscal e paridade de mídia antes da troca. Não significa operação 24/7 homologada.
- **401 no diagnóstico sem chave:** comportamento normal de câmera protegida; usar
  teste de imagem autenticado, não pedir novas senhas à toa.
- **Falha de vídeo apesar da porta acessível:** conferir Wi-Fi/Ethernet, usuário/chave,
  perfil/substream H.264 e permissões locais da Intelbras. Nunca declarar senha errada
  sem prova. Não usar vídeos em H.265 como se fossem H.264.
- **Somente RTMP/P2P proprietário, sem RTSP local utilizável:** manter a arquitetura
  de publicação RTMP para MediaMTX na VM, sem expor câmeras à Internet.
- **Sem quadro ou com codec incompatível:** não salvar, não habilitar monitoramento
  nem desligar VM. Continuar com diagnóstico sanitizado.

## Publicação restrita

- Fonte: branch dedicada; merge na main **somente com autorização explícita**.
- Gate do APK: Gradle, JVM/Node, PostgreSQL isolado e Android instrumentado;
  certificado original, package não debuggable, versionCode 6, SHA256 de saída.
- A migration aditiva para pareamento code6 está apenas preparada no Git:
  aplicar em produção somente mediante aprovação e procedimento controlado;
  instalações já pareadas preservam identidade e fila.
- Nenhuma flag de produção, câmera, site, credencial, Supabase ou VM é alterada
  por esta implementação.
