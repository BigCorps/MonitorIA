# Verificação do host do executor PDV

`preflight-host.ts` é uma verificação local, offline e somente leitura. Não instala dependências, consulta o Supabase, habilita flags, aplica migrations, baixa pesos ou cria recursos pagos. Saída contém apenas códigos e booleanos; stderr de subprocessos, caminhos e valores de configuração não são reproduzidos.

## Preparar uma máquina autorizada

Usar Linux e Node **22.x**. Criar usuário dedicado e diretórios privados conforme `WORKER-HOST.md`. Com o checkout aprovado e ambiente virtual Python 3.10+ ativado:

```bash
npm ci --ignore-scripts
python -m pip install -r scripts/pdv/requirements.txt
node --import tsx scripts/pdv/preflight-host.ts
```

FFmpeg, ffprobe e GNU coreutils (`timeout`) devem estar disponíveis no PATH. A verificação chama apenas comandos de versão/importação, com timeout de 10s e saída limitada por comando. Não redistribui FFmpeg nem modifica o Agent.

O operador deve fornecer `PDV_VISUAL_MODEL_PATH` absoluto para os pesos aprovados, obtidos separadamente após confirmar os termos de uso. SHA esperado: `c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d`. Nenhum download é feito pelo preflight.

Fornecer `PDV_VISUAL_WORK_DIR` absoluto, pertencente ao usuário do serviço, com modo 0700. Configurar **TMPDIR para o mesmo diretório** antes de executar Node, de forma que os vídeos temporários realmente usem a área protegida. A pasta deve existir; o preflight não a cria. Se `PDV_VISUAL_ENV_FILE` estiver configurado, o arquivo deve ser regular e sem permissões para grupo/outros, pertencente a root ou ao usuário do processo.

As configurações obrigatórias são as descritas em `WORKER-HOST.md`. A chave privilegiada permanece somente no ambiente protegido do serviço. O preflight valida presença, HTTPS sem credenciais na URL, organização UUID e inventário autorizado da Ideal Life, sem imprimir valores. Aprovações formais devem estar confirmadas. Na preparação, `PDV_VISUAL_WORKER_ENABLED` e `PDV_VISUAL_LOOP_ENABLED` devem permanecer desligadas; o relatório bloqueia flags ativas.

## Conferir configuração de início aprovada

Somente após os gates operacionais descritos no runbook e autorização de ativação:

```bash
node --import tsx scripts/pdv/preflight-host.ts --for-start
```

Esse modo exige as duas flags já ligadas no ambiente, mas não as altera. Código de saída 0 indica `prepared` ou `start_checks_passed`; 1 indica bloqueio; 2 indica argumentos inválidos. **Não significa que banco, câmera, relógio, modelo, licença, permissões remotas ou cgroup estejam homologados.** `operationalValidation` permanece `not_performed` em todos os relatórios.

## Resultado observado no ambiente de desenvolvimento

Execução real desta verificação encontrou Linux, FFmpeg, ffprobe e GNU timeout disponíveis. O ambiente estava em Node24 e não tinha configuração operacional, pesos aprovados, diretório privado configurado ou o runtime Python/OpenCV fixado; resultado: **blocked**. Não é um host disponibilizado ou homologado para o piloto.

## Interfaces de autorização/proveniência preparadas

O config autenticado pode entregar `integrationCaptureAssignment` somente para
câmeras aprovadas, sob `PDV_INTEGRATION_AGENT_ENABLED=true` e os gates existentes.
A conclusão de vídeo aceita `timingProvenance` opcional, limitada e ligada ao hash;
o estado é somente `reported_unverified`, sem aprovar timestamps. O helper que
valida âncora depende de uma medição autorizada armazenada no servidor; esse
fornecedor de âncoras ainda não está implementado. Não criar esse objeto a partir
do upload para satisfazer o teste. A presença destes campos não encerra a etapa
de captura temporal ou a homologação.
