# Configuração do ambiente MonitorIA Auditoria

Esta etapa usa uma organização, um responsável, um cliente OAuth e vídeos sintéticos. O PR #372 prepara o executor, sem integração comercial.

## Configuração manual no Codex Cloud

1. Abra **Settings → Codex Cloud → Environments → Create environment**, ou crie uma tarefa, selecione **Work in → Cloud → Select environment → Create environment**. Dê o nome **MonitorIA Auditoria** e selecione somente o repositório **BigCorps/MonitorIA** na conexão GitHub autorizada.
2. No setup, use Python 3.12 e Node.js 22.x, as versões da validação web, além de FFmpeg com `libx264` e FFprobe. O setup pode instalar ferramentas. A chave de teste e os tokens devem ser injetados na execução e ficar fora do snapshot publicado, da pasta do Git e dos logs. Execute os testes focados antes de publicar. Os comandos de validação a partir da raiz do repositório são:

   ```sh
   npm ci
   python3 -m venv .venv-monitoria-audit
   .venv-monitoria-audit/bin/python -m pip install cryptography
   ffmpeg -hide_banner -encoders | grep -w libx264
   ffprobe -version
   .venv-monitoria-audit/bin/python -m unittest discover -s test -p 'video_audit*_test.py' -v
   node --import tsx --test test/video-audit-protocol.test.ts test/video-audit-db.test.ts test/web-ci-policy.test.ts
   ```
3. Em **Network access**, use acesso restrito com o preset de gerenciadores de pacotes para instalar as dependências. Para a prova entre tarefas, adicione os hosts exatos do emissor e do broker sintéticos já autorizados, somente se forem serviços HTTP acessados por este executor. Use HTTPS na porta 443 para os destinos que receberem Network Secrets. O callback `http://127.0.0.1:47531/callback` fica no Chrome e no listener da primeira tarefa. Não adicione o domínio do Supabase por conveniência. Se o broker devolver links assinados de um bucket privado dedicado, a política pode precisar do host exato desse bucket para as transferências autorizadas.
4. Em **Manage → Environment variables** e **Manage → HTTP secrets**, declare os vínculos abaixo. Para os valores pessoais, use **Settings → Codex Cloud → Personal vault → Add → Selected environments → MonitorIA Auditoria**. Use **Environment variable** para valores que o processo precisa ler diretamente e **Network secret** para a credencial que o proxy deve inserir apenas no destino HTTPS correspondente.
5. Revise a configuração, clique em **Publish** e use **Start a new task** em duas execuções efetivamente distintas selecionando **MonitorIA Auditoria** e a branch `codex/preparo-revisao-visual`. Anote os dois IDs de tarefa e confirme em cada uma a versão publicada e os vínculos ativos. Prosseguir uma conversa existente conserva a tarefa original e não comprova persistência entre tarefas.

### Vínculos para o ensaio entre tarefas

Os nomes são os propostos para o provisionamento. A suíte local de loopback cria as próprias credenciais em memória. Os vínculos abaixo só são necessários para o ensaio que usa um emissor e um armazenamento externos ao executor. O broker e o adaptador de transporte ainda precisam ser disponibilizados no ambiente autorizado.

| Nome | Tipo | Valor e escopo |
| --- | --- | --- |
| `MONITORIA_SYNTHETIC_CLIENT_ID` | Variável | Identificador estático do cliente descartável, por exemplo `audit-monitoria-synthetic-bp`. |
| `MONITORIA_SYNTHETIC_CLIENT_SECRET` | Variável secreta pessoal | Segredo aleatório exclusivo do cliente sintético. O cliente existente precisa do valor para a troca OAuth. Use-o apenas no ensaio e descarte ao concluir. |
| `MONITORIA_SYNTHETIC_ORG_ID` | Variável | UUID da única organização sintética. |
| `MONITORIA_SYNTHETIC_PRINCIPAL_ID` | Variável | UUID do responsável sintético vinculado à autorização. |
| `MONITORIA_SYNTHETIC_RUN_ID` | Variável | Mesmo UUID do ensaio nas tarefas A e B, separado de qualquer auditoria real. |
| `MONITORIA_SYNTHETIC_ISSUER` | Variável | URL canônica do mesmo emissor sintético nas duas tarefas. O transporte do PR aceita loopback IPv4. Para um emissor mantido em um serviço existente, use encaminhamento privado autorizado, com o mesmo endereço e porta de loopback em ambas as tarefas, ou qualifique primeiro um transporte sintético HTTPS explicitamente separado. |
| `MONITORIA_SYNTHETIC_BROKER_URL` | Variável | URL HTTPS do broker de teste já autorizado, com acesso restrito ao run e à organização sintética. |
| `MONITORIA_SYNTHETIC_BROKER_TOKEN` | Network Secret | Credencial não administrativa e descartável, restrita ao broker de teste. Em **Allowed domains**, use só o host exato do broker. A aplicação envia o placeholder no header que o broker espera. |
| `MONITORIA_SYNTHETIC_VAULT_KEY` | Variável secreta pessoal | Chave local de 32 bytes, por exemplo codificada em Base64 com validação de comprimento após decodificar. Fornecer o mesmo valor à mesma identidade nas duas tarefas por canal separado do armazenamento cifrado. |

O callback fixo é `http://127.0.0.1:47531/callback`, com listener na porta 47531 na máquina do Chrome. A audiência deve ser a URL completa do emissor sintético. O parâmetro `resource` aparece uma vez em cada etapa. A URL operacional da MonitorIA permanece `https://monitoria.cam/mcp/auditoria`.

Um Network Secret fornece um placeholder ao processo. Não serve como chave para AES-GCM local. A credencial de administração do Supabase não é necessária em nenhuma etapa do executor. Se o armazenamento autorizado for um volume compartilhado com identidade de sistema estável, use `FileVault` e a mesma entrada cifrada. Se for remoto, o broker precisa persistir estado de renovação e revisão com atualização condicional, conservar a intenção de rotação antes da troca e controlar exclusão mútua e expiração. A proposta para esse caminho está no [guia de persistência](AUDITORIA-CLOUD-PERSISTENCIA.md).

## O que pode ser feito no workspace

O Codex prepara código, testes, branch, comandos de setup e diagnósticos do ambiente atual. Com um ambiente publicado e os vínculos prontos, pode verificar a configuração observada, executar o ensaio e registrar somente IDs, contadores e vereditos técnicos.

O proprietário do workspace precisa conectar o repositório na interface, publicar o ambiente no escopo aprovado e inserir os valores no Personal vault ou provedor corporativo autorizado. A sessão atual é o ambiente padrão e o comando de consulta de tarefas retornou HTTP 401. A identidade que puder iniciar as duas novas tarefas precisa ser confirmada. O operador autorizado também precisa fornecer o emissor sintético estável e o meio de armazenamento autorizado antes da prova remota. Esses passos não exigem contratar um serviço adicional se os recursos já existirem.

## Critério de sucesso entre tarefas

- **A:** concluir consentimento sintético no Chrome pelo callback fixo. Persistir o par inicial, o resultado sintético e um checkpoint pendente. Registrar o tempo de vencimento, sem valores OAuth. Encerrar a tarefa.
- **B:** confirmar ID distinto e workspace novo, esperar o vencimento do acesso e recuperar o estado. Observar uma única renovação no mesmo emissor, persistir o par atualizado, reabrir a entrada e validar uma leitura sintética. Recuperar os registros finalizados e completar o pendente sem nova análise do que já foi concluído.
- O checkpoint padrão contém registros, sem MP4. Preservação remota de mídia exige indicar o `file_id` interrompido, a justificativa, a autorização específica e o horário máximo de descarte. O backend tem de aplicar o prazo no objeto e revogar a leitura no vencimento. A confirmação retira a mídia do próximo checkpoint. A retirada do índice, por si só, não apaga o objeto antigo.
- Os dois workers de teste veem só a organização sintética. Registrar que a revisão do cofre foi atualizada e que os metadados de um segundo escopo não podem ser lidos.

## Piloto da Unidade 1 da Bom Preço em uma tarefa

A referência já inventariada de 16/12/2026 é de **377 arquivos distintos**, **3.059.835.099 bytes** e a impressão digital `33ed2d2c119692f7c68454fd33873b0de0155c7e5c7196d75fb0a549382b32cc`. O foco inicial é a unidade da câmera Intelbras 1 da Bom Preço. Confirmar no cadastro que ela corresponde à Unidade 1 e limitar o consentimento à unidade e à câmera. A Ideal Life fica para a etapa seguinte.

Pelo espaço observado de aproximadamente 19 GB livres no executor, o volume dos MP4s cabe em uma tarefa. Reserve margem para quadros, prefira lotes e mantenha o original em cache privado enquanto a tarefa estiver em andamento. Como referência de planejamento, 3,06 GB levariam cerca de 20 minutos a 20 Mbit/s contínuos, antes das pausas e tentativas. A inspeção visual tende a dominar o tempo. Mesmo um cenário hipotético de 30 segundos por arquivo representa 3h08min, e o tempo real depende da duração, dos cruzamentos e do nível de revisão. Isso não comprova que o runtime ou a janela de acesso sustentem a execução inteira.

Antes de uma auditoria real, confirmar por autorização separada o escopo da Unidade 1, o acesso ao MCP de produção e a possibilidade de renovar a sessão **dentro** da tarefa. Conferir a vigência dos arquivos pelo inventário autorizado antes do início. A primeira expiração observada no conjunto de 16/12 é em 23/12, no horário de Brasília. Registrar lotes concluídos, continuar no mesmo workspace e interromper com relatório parcial se o acesso vencer ou a prova ficar incompleta. Preservação de clipes além da vigência depende de autorização específica. A opção de uma tarefa é tecnicamente plausível como piloto, com a persistência diária em etapa separada.

[Documentação do Codex Cloud](https://learn.chatgpt.com/docs/environments/cloud-environments.md)
