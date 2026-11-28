# Câmera sem senha no Windows 24/7 1.0.8

## Instalação e uso

Instale a candidata Authenticode por cima da versão atual. No painel de configuração, abra **Conectar sem senha**, selecione o computador e clique em **Gerar link de conexão**. No Mibo Smart, abra a câmera, entre em **Configuração RTMP**, escolha **Personalizado**, cole o único link e salve. Trocar um destino existente pode interromper a transmissão para outro serviço. Aguarde a imagem e escolha **Usar esta câmera**.

A câmera e o computador precisam compartilhar uma rede privada. Em redes de convidados ou com isolamento Wi-Fi, não há acesso direto entre dispositivos. O fluxo usa RTMP sem criptografia na rede local. O link concede o direito de publicar naquela fonte durante sua autorização. Use **Revogar link** ou **Gerar novo link** no mesmo painel para substituir a credencial.

Se o endereço do computador mudar, o painel indica que é preciso copiar um novo link. O nome, o vínculo e o histórico da câmera permanecem. A escolha automática considera interfaces físicas em redes privadas ou de domínio, com prioridade pela rota padrão e métrica. A regra de firewall usa programa, IP de destino, porta e sub-rede de origem, com travessia de borda desabilitada. Se a rede estiver pública ou a política do Windows bloquear a regra, confirme a configuração com quem administra o computador.

[Manual Mibo Smart](https://manual-mibo.intelbras.com.br/pt-br/manual.html)

## Homologação

- Merge e aplicação da migração do backend exigem aprovação. O aplicativo não precisa gravar o link, o IP de ingresso ou a chave de publicação no banco. A sessão armazena coordenadas e JPEG somente em envelope cifrado, que expira após dez minutos. O link é derivado no navegador e no Agent de uma troca ECDH transitória.
- Autorize o despacho Windows 24/7 da branch de desenvolvimento para assinar a candidata e testar a instalação limpa e os upgrades da 1.0.6 compat1 e da 1.0.7 assinada. O workflow publica arquivos apenas num Draft de Downloads.
- Em um Windows descartável, valide firewall privado, processo do receptor após falha/reboot, recuperação de rede e operação em CPU sem AVX. No Mibo físico, valide a URL no único campo, a prévia, a confirmação e a retomada após desligar a câmera. Confirme que adicionar ou revogar uma segunda câmera mantém a primeira transmitindo.
- Confira o Authenticode de `MonitorIA-Setup.exe`, a assinatura Ed25519 de `SHA256SUMS.txt` e o SHA-256 do instalador antes de qualquer distribuição.

## Reversão

Pare o serviço e preserve uma cópia protegida de `%ProgramData%\MonitorIA`. Reinstale a candidata 1.0.7 do rascunho aprovado ou a 1.0.6 compat1 por cima. Evite desinstalar, pois a desinstalação remove a configuração local. O fluxo de configuração sem senha exige a 1.0.8. [Execução assinada da 1.0.7](https://github.com/BigCorps/MonitorIA/actions/runs/45450183588) · [Instalador de rollback 1.0.6 compat1](https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6-windows-compat1/MonitorIA-Setup.exe)
