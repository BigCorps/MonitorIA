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

O worker remoto `scripts/video_audit_synthetic_remote.py` lê os vínculos abaixo. O servidor `scripts/video_audit_synthetic_service.py` concentra emissor OAuth sintético e armazenamento SQLite com conteúdo cifrado para um ensaio. O host deve manter o diretório privado entre as tarefas. A suíte local usa loopback e reinicia o serviço sobre o mesmo arquivo antes da renovação.

| Nome | Tipo | Valor |
| --- | --- | --- |
| `MONITORIA_SYNTHETIC_APPROVED_HOST` | Variável | Nome DNS exato do host isolado aprovado. Excluir esquema, porta, barra, curingas e ponto final. |
| `MONITORIA_SYNTHETIC_ORIGIN` | Variável | `https://<HOST_APROVADO>`, HTTPS na porta 443 sem barra final. |
| `MONITORIA_SYNTHETIC_BROKER_URL` | Variável | `https://<HOST_APROVADO>/audit-synthetic/<RUN_ID>`, sem barra final. |
| `MONITORIA_SYNTHETIC_CLIENT_ID` | Variável | `audit-monitoria-synthetic-bp`. |
| `MONITORIA_SYNTHETIC_RUN_ID` | Variável | UUID do ensaio descartável, igual nas tarefas A e B. |
| `MONITORIA_SYNTHETIC_ORG_ID` | Variável | UUID de uma organização fictícia do ensaio. |
| `MONITORIA_SYNTHETIC_PRINCIPAL_ID` | Variável | UUID de um responsável fictício do ensaio. |
| `MONITORIA_SYNTHETIC_CLIENT_SECRET` | Segredo pessoal como variável direta | Valor descartável gerado com pelo menos 32 bytes aleatórios e codificado em Base64URL. Mesmo valor do campo privado `client_secret` do servidor. |
| `MONITORIA_SYNTHETIC_BROKER_TOKEN` | **Network Secret** | Outro valor descartável, gerado independentemente. Mesmo valor de `broker_token` do servidor. Em **Allowed domains**, selecione apenas `<HOST_APROVADO>`. |
| `MONITORIA_SYNTHETIC_VAULT_KEY` | Segredo pessoal como variável direta | Chave de 32 bytes aleatórios em Base64 padrão, com padding. Igual nas tarefas A e B. Permanece fora do host do broker e do SQLite. |

O worker deriva o emissor e a audiência `https://<HOST_APROVADO>/audit-synthetic/<RUN_ID>/mcp/auditoria`. O callback cadastrado é `http://127.0.0.1:47531/callback`. A suíte remota valida state, PKCE S256, emissor e a URL de retorno ao receber o redirecionamento, sem abrir outra sessão de navegador. O retorno pelo Chrome foi verificado no ensaio de loopback anterior. O endereço operacional da MonitorIA continua `https://monitoria.cam/mcp/auditoria`.

### Preparar o serviço no host isolado existente

Para o ensaio na VM via ngrok, use o [roteiro com hostname e vínculos atribuídos](AUDITORIA-SINTETICA-NGROK.md). A configuração genérica abaixo descreve os requisitos do serviço quando se usa um proxy HTTPS próprio.

O operador precisa de uma conta de serviço sem privilégios de administrador, Python 3.12, checkout do SHA deste PR, um diretório privado durável com modo `0700` e um proxy HTTPS já autorizado. O serviço depende da biblioteca padrão. Configure o proxy para encaminhar **somente** o prefixo `/audit-synthetic/<RUN_ID>/` para `127.0.0.1:47532`, preservando método, caminho, query e `Authorization`. Retire headers, query e corpos dos logs. Restrinja o acesso ao executor autorizado e desative cache nesse prefixo. Não publique o listener como um serviço HTTP direto.

Injete o JSON a seguir pela entrada padrão de `python3 scripts/video_audit_synthetic_service.py`, usando o mecanismo privado do supervisor já existente. Os marcadores entre ângulos representam valores do operador. Use `expires` como epoch Unix em segundos. Uma janela de duas horas a partir do início é suficiente para o ensaio recomendado, e o fixture exige um prazo futuro de até 24 horas. A mesma configuração precisa permanecer idêntica num reinício durante o ensaio.

```json
{
  "origin": "https://<HOST_APROVADO>",
  "approved_host": "<HOST_APROVADO>",
  "run_id": "<RUN_ID>",
  "organization_id": "<ORG_ID_SINTETICO>",
  "principal_id": "<RESPONSAVEL_ID_SINTETICO>",
  "client_id": "audit-monitoria-synthetic-bp",
  "client_secret": "<SEGREDO_OAUTH_SINTETICO>",
  "broker_token": "<CREDENCIAL_DISTINTA_DO_BROKER>",
  "path": "<DIRETORIO_PRIVADO_DURAVEL_NO_HOST>",
  "port": 47532,
  "expires": 0,
  "first_access_ttl": 10,
  "access_ttl": 1800
}
```

O valor `0` de `expires` é ilustrativo e precisa ser substituído. O arquivo `synthetic.sqlite` conserva hashes do emissor, o par cifrado pelo executor e o checkpoint cifrado. A troca do par usa controle de revisão. Apenas a ferramenta `synthetic_status` está disponível. O broker não usa o Supabase e o ensaio não transfere MP4. Ao concluir, desabilite o prefixo, encerre o serviço e descarte o diretório e as credenciais daquele run segundo a política de retenção de testes.

### Executar em duas tarefas

Na tarefa A, use o ambiente **MonitorIA Auditoria**, a branch `codex/preparo-revisao-visual` e um diretório novo com modo `0700`.

```sh
umask 077
mkdir -p ./work
python3 scripts/video_audit_synthetic_remote.py check ./work/monitoria-audit-synthetic-a
python3 scripts/video_audit_synthetic_remote.py A ./work/monitoria-audit-synthetic-a
```

Anote `source_expiry`, que não é credencial. Após esse horário, abra uma **nova** tarefa Cloud no mesmo ambiente e no mesmo SHA. Use outro diretório privado e os mesmos vínculos de run.

```sh
umask 077
mkdir -p ./work
python3 scripts/video_audit_synthetic_remote.py check ./work/monitoria-audit-synthetic-b
python3 scripts/video_audit_synthetic_remote.py B ./work/monitoria-audit-synthetic-b
python3 scripts/video_audit_synthetic_remote.py C ./work/monitoria-audit-synthetic-reopen
```

Use C enquanto restarem mais de 75 segundos de validade no acesso renovado. B deve retornar `restored_note=true`, `rotated=true`, `synthetic=true` e `media_bytes=0`. C comprova releitura do par atualizado com `rotated=false`. Guarde os IDs distintos de A e B. O teste local também verifica reinício do servidor, rejeição de duas renovações concorrentes, retomada após a emissão anterior ao checkpoint e recusa de um escopo incorreto.

## O que pode ser feito no workspace

O Codex prepara código, testes, branch, comandos de setup e diagnósticos do ambiente atual. Com um ambiente publicado e os vínculos prontos, pode verificar a configuração observada, executar o ensaio e registrar somente IDs, contadores e vereditos técnicos.

O ambiente MonitorIA Auditoria já foi publicado pelo proprietário. A sessão atual ainda está no ambiente padrão, sem os vínculos. O operador autorizado precisa indicar o host isolado existente, configurar seu proxy e diretório privado e cadastrar os valores no Personal vault. Inicie duas tarefas novas selecionando o ambiente publicado. A consulta encontrou apenas a branch principal do Supabase da MonitorIA e nenhum ambiente customizado da Vercel para este uso. O serviço sintético foi validado localmente, sem publicação nesses destinos.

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
