# Executor visual em uma máquina autorizada

**Software preparado, host não provisionado ou homologado.** Esta página não ativa produção e não significa que a câmera da Ideal Life já foi testada. O detector atual continua experimental; o resultado externo é inconclusivo. Nenhum recurso pago é contratado pelos comandos abaixo.

## Requisitos

Uma máquina Linux x86_64 autorizada, Node 22, Python 3.10+, FFmpeg/ffprobe e dependências fixadas de `scripts/pdv/requirements.txt`. A referência sintética utilizou dois núcleos e cerca de 102 MiB de RSS apenas na inferência; isso **não** dimensiona o pipeline completo nem várias câmeras. Reserve espaço privado para vídeos temporários (até 200 MiB por trabalho), quadros e dependências. Não usar NFS para a fila local experimental. Este executor usa a fila persistente do Supabase, não o SQLite local.

É necessário confirmar os termos aplicáveis aos pesos ONNX e a adequação aos produtos antes de distribuição e homologação; veja `CPU-PILOT-RUNBOOK.md`. O host precisa de saída HTTPS para o projeto Supabase autorizado. Não disponibilize porta HTTP nem RTSP. Credenciais de câmera não são utilizadas pelo executor.

## Preparação sem ativação

Executar a partir da raiz do checkout da branch aprovada. Instalar dependências Node e Python conforme o runbook; providenciar o arquivo ONNX com hash aprovado. Não há download automático de pesos. Manter a árvore do repositório e a pasta de trabalho acessíveis apenas ao operador responsável.

O host precisa de configuração de servidor protegida, fora do Git: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PDV_LEGAL_PILOT_ORGANIZATION_ID`, `PDV_LEGAL_VERIFIED_TERMINALS_JSON`, `PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED`, `PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED` e `PDV_VISUAL_MODEL_PATH`. A service role tem poder amplo: manter em ambiente do processo protegido, nunca no navegador, argumentos de comando ou logs. Não copie secrets no chat. O provisionamento e as migrations continuam etapas autorizadas separadamente.

Sem `PDV_VISUAL_WORKER_ENABLED=true`, a execução unitária retorna `off`. O loop exige também `PDV_VISUAL_LOOP_ENABLED=true`. Os gates persistentes continuam desligados por padrão; uma variável não substitui autorização do banco. A criação automática de especificações exige evidência temporal realmente verificada; não marcar os horários solicitados como horários capturados.

## Comandos

```bash
node --import tsx scripts/pdv/visual-worker.ts
node --import tsx scripts/pdv/run-worker-loop.ts
```

O primeiro comando executa uma iteração; o segundo mantém iterações sequenciais, sem sobreposição neste processo. O loop espera cinco segundos quando ocioso, um segundo após resultado e faz espera progressiva de 2 a 60 segundos para respostas válidas de indisponibilidade. Cada processo do loop limita-se a 10.000 iterações, saindo para renovação supervisionada. Não iniciar duas instâncias manualmente; o banco serializa claims por organização, mas um supervisor do host ainda precisa controlar processos antigos.

SIGTERM/SIGINT solicita parada: nenhuma nova iteração começa, e a atual termina antes de sair. O launcher limita uma iteração a 145 segundos, limita a saída a 8 KiB e descarta stderr privado. Saída inválida, encerramento anormal ou timeout geram `halted`/código 2, **sem retry automático**, porque o processador de inferência possui grupo próprio e a ausência do processo principal não comprova término de todos os descendentes. Não configurar reinício automático para código 2 sem primeiro encerrar e conferir o grupo de controle do serviço.

## Supervisão do host

Em systemd, usar usuário dedicado, diretório de trabalho fixo, ambiente protegido e `KillMode=control-group`; manter tempo de parada suficiente para a iteração em andamento (por exemplo, 160s). Antes de reiniciar após `halted`, parar o serviço inteiro, verificar que seu cgroup não contém descendentes e só então iniciar novamente. Não confiar apenas em PID do processo Node. Uma unidade systemd concreta depende dos caminhos e usuário reais do host; não foi instalada nem validada aqui. Evitar políticas `Restart=always` que contornem o halt de segurança.

A etapa de leitura/reautorização tem orçamento de rede; o processamento CPU é supervisionado, com prazo próprio menor que a reserva do banco. A persistência verifica fencing, digest e escopo novamente. Falha de rede ou perda da reserva não deve ser reportada como conferência concluída. Métricas e custo de CPU permanecem estimativas/ausentes enquanto a tarifa e o hardware real não forem medidos; chamadas de provedor neste caminho são zero.

## Gate para demonstração real

Antes de ligar o loop: validar migrations em ambiente aprovado, autorização e escopo, produtor de trabalhos, downloads privados e retorno ao painel; sincronizar relógios; confirmar clipes completos, modelo/pesos e retenção; executar os dez cenários autorizados na Ideal Life. Testar queda/reinício e código 2 com o supervisor real. Documentar CPU, memória, latência, erros, inconclusivos e custo. Nenhuma dessas validações de host/câmera foi realizada por esta página.

### Unidade systemd concreta para revisão no host

O exemplo abaixo exige criar o usuário `monitoria-pdv`, preparar `/opt/monitoria` com o checkout e um arquivo `/etc/monitoria-pdv/worker.env` legível apenas pelo administrador/serviço. Ajustar `ExecStart` para o Node 22 real. **Não instalar por cópia sem conferir os caminhos, permissões, versão e cgroup do host.** Não foi instalado neste trabalho.

```ini
[Unit]
Description=MonitorIA visual pilot worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=monitoria-pdv
Group=monitoria-pdv
WorkingDirectory=/opt/monitoria
EnvironmentFile=/etc/monitoria-pdv/worker.env
ExecStart=/usr/bin/node --import tsx /opt/monitoria/scripts/pdv/run-worker-loop.ts
KillMode=control-group
TimeoutStopSec=2s
SendSIGKILL=yes
Restart=on-failure
RestartPreventExitStatus=2
RestartSec=10s
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
LimitCORE=0

[Install]
WantedBy=multi-user.target
```

O serviço encerra todo o cgroup ao parar, inclusive subprocessos que criaram outro grupo de processo. A parada pelo systemd é deliberadamente limitada a dois segundos; pode interromper o trabalho em andamento, que será recuperado pelo lease. Isso é diferente do SIGTERM enviado apenas ao loop pelo operador, que espera a iteração atual. Código 2 exige verificação e reinício manual. Não habilitar `RestartForceExitStatus=2`.

No host de homologação, provocar timeout, encerramento por sinal e falha do processo principal; verificar `systemctl show -p MainPID -p ControlGroup -p Result` e que o cgroup foi esvaziado antes de reiniciar. Também conferir que nenhum outro host está rodando o mesmo piloto enquanto essa proteção não tiver sido validada. O timeout de 145s do launcher mais o teardown de 2s foi escolhido para caber na reserva de 150s, mas **não substitui teste de cgroup, relógio e scheduling no hardware real nem comprova segurança multihost**. Se esse envelope não for garantido, manter uma única máquina piloto autorizada e desabilitar retomada automática até resolver o supervisor.

## Origem dos horários: limite atual do piloto

A conclusão de clipes do Agent atual informa duração, hash e estado, mas não
informa um timestamp absoluto comprovado do primeiro quadro. A descoberta usa
somente `pdv_visual_evidence_timings` aprovados e vinculados ao hash exato do
arquivo. Não copia `clip_starts_at` da solicitação para preencher essa tabela.
Uma calibração de câmera não aprova automaticamente todos os clipes seguintes.

Assim, o piloto pode processar automaticamente os materiais já verificados,
mas a aprovação temporal de novos clipes ainda exige medição autorizada.
Eliminar essa intervenção requer validar uma fonte temporal confiável no
protocolo de evidências, potencialmente uma evolução separada do Agent. Não
houve alteração em `agent/**`, instaladores ou releases nesta implementação.
Antes de propor qualquer publicação nativa, medir o comportamento dos clipes
reais e preparar uma mudança compatível, com testes de relógios, reinício,
segmentos faltantes, remux/transcodificação e atraso da API. Não declarar
monitoramento contínuo por compra com base apenas em clipes de acontecimentos.
