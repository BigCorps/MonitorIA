# Cofre e renovação do MCP privado no Codex

O adaptador `FileVault` em `scripts/video_audit_vault.py` mantém o par OAuth cifrado em um diretório privado. O arquivo autentica o vínculo com recurso, cliente, organização e responsável. Vincule organização e responsável à autorização real no momento do provisionamento. Essas duas referências locais separam as entradas e não são uma afirmação sobre o conteúdo de um token opaco. O emissor continua aplicando os vínculos da autorização.

A execução precisa de Python, da biblioteca `cryptography`, da mesma identidade de sistema, de um volume privado durável com suporte a `flock` e renomeação atômica e da mesma chave de 32 bytes. O executor deve obter a chave de um cofre ou provedor de credenciais já autorizado, separado do volume. Não gravar a chave junto ao arquivo cifrado nem colocá-la em histórico, argumentos, Git ou logs. O adaptador mantém a chave do cliente OAuth fora do arquivo de estado. A configuração padrão do CLI com armazenamento local também não prova persistência entre máquinas independentes.

## Ensaio local no executor hospedado

```sh
python3 -m unittest discover -s test -p 'video_audit_oauth_execution_test.py' -v
```

O teste usa HTTP apenas no loopback IPv4, um emissor e uma ferramenta de status sintéticos e o callback `http://127.0.0.1:47531/callback`. A porta deve estar livre. O primeiro processo conclui o fluxo com PKCE S256, state, identificação do emissor e um único recurso RFC 8707. Um cliente HTTP simula a navegação até o callback local. O segundo processo espera o vencimento, lê o mesmo cofre, renova com o cliente confidencial e verifica o novo acesso pela ferramenta de status. Um terceiro processo comprova que o par rotacionado ficou persistido e pode ser reutilizado. A suíte também testa proteção contra chave ou escopo incorreto e a recuperação em caso de interrupção ambígua.

`SyntheticOAuth` aceita uma porta local e fixa o host em `127.0.0.1`. Seu transporte não usa proxy, bloqueia redirecionamentos para troca de tokens e não oferece acesso a evidências. A entrada de produção `rotating_session` continua usando exclusivamente `https://monitoria.cam/mcp/auditoria` para audiência, troca e MCP. O teste deve rodar com credenciais descartáveis.

Com `FileVault`, processos da mesma autorização mantêm um bloqueio exclusivo durante a renovação e persistem a intenção antes de enviar o refresh. Se uma interrupção deixar o resultado incerto, o arquivo fica marcado e o próximo processo encerra sem repetir o token. Para retomar, revogue a autorização afetada, faça novo consentimento no ambiente autorizado e inicialize uma entrada em um novo diretório privado. A aposentadoria do estado antigo segue a política de retenção da operação.

## Para concluir a homologação

1. Validar o callback pelo navegador do Codex Cloud com o listener na mesma máquina. Usar o cliente confidencial e o responsável sintéticos do ambiente isolado. O teste automatizado de loopback exercita o protocolo, incluindo o retorno real no endereço fixo, com navegador simulado.
2. Confirmar que duas execuções hospedadas independentes veem o volume persistente com os mesmos arquivos e a mesma identidade de acesso. Injetar a mesma chave por um provedor de credenciais aprovado, fora do volume. O ensaio automatizado executa processos separados no mesmo executor, com chave sintética em memória.
3. Emitir os tokens de curta duração exclusivamente para essa autorização sintética. Encerrar a primeira execução. Reiniciar após o vencimento, verificar uma única renovação, a substituição dos tokens e uma leitura de status sintética. Em uma autorização descartável, verificar também a rejeição de refresh reutilizado e a revogação.
4. Registrar status, configuração do callback e resultados booleanos. Para o fluxo real, tratar a ativação e os consentimentos comerciais como etapas separadas.

A prova atual usa a infraestrutura já disponível no executor. Se o executor corporativo não oferecer volume durável e injeção segura de chave, o responsável precisa apontar um mecanismo já autorizado antes do teste entre instâncias hospedadas. Consulte o [guia do MCP privado](MCP-AUDITORIA-PRIVADA.md) para as condições operacionais de produção e o [guia da revisão visual](AUDITORIA-VISUAL-LOCAL.md) para a etapa de exame de evidências.
