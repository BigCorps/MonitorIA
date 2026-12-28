# Laboratório sintético da MonitorIA via ngrok

A VM `vm-monitoria-cloud-01` mantém o emissor OAuth sintético e o broker SQLite. O conector ngrok abre uma conexão de saída e oferece HTTPS em `https://voting-immovable-sprout.ngrok-free.dev`. O laboratório escuta em `127.0.0.1:47532`. O callback OAuth permanece `http://127.0.0.1:47531/callback` no executor. Nenhuma regra de entrada, registro DNS ou proxy existente precisa ser alterado.

O túnel encaminha somente `/audit-synthetic/<RUN_ID>/` e a aplicação exige as credenciais sintéticas nos endpoints de escrita e leitura protegida. O ngrok termina TLS e pode processar o tráfego do ensaio. Use exclusivamente credenciais descartáveis e uma organização fictícia. O broker guarda os tokens rotacionados e checkpoints como conteúdo cifrado pelo executor. O ensaio não transfere vídeos. O MCP comercial continua em `https://monitoria.cam/mcp/auditoria`.

## Preparar na VM

Use a sessão SSH já autorizada de `monitoriaops` e um checkout limpo do SHA revisado. O script instala o binário isoladamente em duas etapas. Ele baixa e extrai o pacote assinado como operador, sem alterar o APT da VM. O operador instala depois o binário revisado em `/opt`.

```sh
hostnamectl --static
dpkg --print-architecture
python3 --version
ss -ltn '( sport = :80 or sport = :443 or sport = :47532 or sport = :4040 )'
systemctl cat monitoria-audit-synthetic.service monitoria-audit-ngrok.service
getent passwd monitoria-audit-lab
```

Confirme `amd64`, Python 3.10 ou superior, a porta 47532 livre e a ausência das unidades e do usuário de serviço na primeira instalação. Se qualquer nome já existir, confirme que pertence a este laboratório antes de reutilizá-lo. Mantenha as portas de entrada fechadas. A VM precisa de DNS e HTTPS de saída para o download oficial e os endpoints exigidos pelo agente ngrok. [Rede de saída do ngrok](https://ngrok.com/docs/agent/connectivity/)

```sh
(
set -eu
STAGE_PARENT=$(mktemp -d)
bash scripts/stage_video_audit_ngrok.sh "$STAGE_PARENT/stage"

sudo useradd --system --user-group --no-create-home \
  --shell /usr/sbin/nologin monitoria-audit-lab
sudo install -d -o root -g root -m 0755 /opt/monitoria-audit-synthetic
sudo install -d -o root -g root -m 0700 /etc/monitoria-audit-synthetic
sudo install -o root -g root -m 0755 "$STAGE_PARENT/stage/ngrok" \
  /opt/monitoria-audit-synthetic/ngrok
sudo install -o root -g root -m 0644 \
  scripts/video_audit_client.py scripts/video_audit_synthetic_service.py \
  /opt/monitoria-audit-synthetic/
sudo install -o root -g root -m 0644 \
  scripts/prepare_video_audit_ngrok_vm.py /opt/monitoria-audit-synthetic/
sudo install -o root -g root -m 0644 \
  docs/operations/examples/monitoria-audit-synthetic.service \
  docs/operations/examples/monitoria-audit-ngrok.service /etc/systemd/system/
)
```

O preparador fixa o ngrok em `3.39.16`. Em caso de falha na assinatura, na impressão digital da chave ou na versão, pare e revise a origem antes de instalar. [Instalação oficial do ngrok](https://ngrok.com/docs/agent/cli/)

## Cadastrar as credenciais

1. No painel da conta ngrok, crie ou selecione um **Authtoken** dedicado ao conector deste ensaio. Em **Settings → Observability**, confirme **Full Capture** desabilitado e ausência de exportação de requisições e respostas do laboratório. Com a captura completa desativada, o plano Free retém metadados por 24 horas, incluindo o caminho sem os valores da query e o esquema de autenticação sem a credencial. O conector também desliga a inspeção local e os logs do agente. [Dados retidos pelo Traffic Inspector](https://ngrok.com/docs/obs/traffic-inspection/http-requests/#what-traffic-inspector-stores)
2. Na sessão SSH interativa, execute os comandos abaixo. Digite ou cole os valores apenas nos prompts ocultos. O preparador grava arquivos `0600` no diretório privado `/etc/monitoria-audit-synthetic` e rejeita tentativas de sobrescrita. O primeiro prompt recebe o Authtoken do ngrok. O segundo comando recebe dois valores diferentes, gerados pelo operador com 32 bytes aleatórios cada, codificados em Base64URL sem padding. Reserve-os no cofre para os vínculos do Codex Cloud.

```sh
sudo /usr/bin/python3 -B /opt/monitoria-audit-synthetic/prepare_video_audit_ngrok_vm.py ngrok-token

sudo /usr/bin/python3 -B /opt/monitoria-audit-synthetic/prepare_video_audit_ngrok_vm.py fixture \
  --run-id ffeb4b21-e684-47db-aeba-13c99aba4b69 \
  --organization-id 1be63111-e588-4f03-9492-c53779cf024d \
  --principal-id 37193f99-e90c-410a-88ef-fd1a59a1734b
```

Execute `fixture` próximo ao início da tarefa A. A janela de duas horas da aplicação começa ao gerar a configuração. As duas unidades também têm limite de execução de duas horas, sem habilitação no boot. O SQLite fica em `/var/lib/monitoria-audit-synthetic`. Para retomar este ensaio, reinicie com a mesma configuração e o mesmo SQLite. Um novo ensaio requer novos UUIDs, novos segredos e um diretório de estado limpo após o encerramento e descarte autorizado deste ensaio.

## Configurar o ambiente MonitorIA Auditoria

Adicione `voting-immovable-sprout.ngrok-free.dev` à allowlist de rede do ambiente publicado. Mantenha os vínculos limitados ao ambiente **MonitorIA Auditoria**.

| Nome | Tipo | Valor |
| --- | --- | --- |
| `MONITORIA_SYNTHETIC_APPROVED_HOST` | Variável | `voting-immovable-sprout.ngrok-free.dev` |
| `MONITORIA_SYNTHETIC_ORIGIN` | Variável | `https://voting-immovable-sprout.ngrok-free.dev` |
| `MONITORIA_SYNTHETIC_BROKER_URL` | Variável | `https://voting-immovable-sprout.ngrok-free.dev/audit-synthetic/ffeb4b21-e684-47db-aeba-13c99aba4b69` |
| `MONITORIA_SYNTHETIC_RUN_ID` | Variável | `ffeb4b21-e684-47db-aeba-13c99aba4b69` |
| `MONITORIA_SYNTHETIC_ORG_ID` | Variável | `1be63111-e588-4f03-9492-c53779cf024d` |
| `MONITORIA_SYNTHETIC_PRINCIPAL_ID` | Variável | `37193f99-e90c-410a-88ef-fd1a59a1734b` |
| `MONITORIA_SYNTHETIC_CLIENT_ID` | Variável | `audit-monitoria-synthetic-bp` |
| `MONITORIA_SYNTHETIC_CLIENT_SECRET` | Personal Vault, vínculo como variável direta | Segredo OAuth sintético cadastrado pelo prompt. O executor precisa lê-lo para autenticar o cliente. |
| `MONITORIA_SYNTHETIC_BROKER_TOKEN` | Personal Vault, vínculo como Network Secret | Credencial distinta do broker cadastrada pelo prompt. Permita somente o hostname do laboratório em HTTPS na porta 443. |
| `MONITORIA_SYNTHETIC_VAULT_KEY` | Personal Vault, vínculo como variável direta | Gere 32 bytes aleatórios em Base64 padrão com padding e use a mesma chave nas duas tarefas. Mantenha-a fora da VM. |

O Authtoken do ngrok fica somente na VM. As três entradas do Personal Vault são distintas. Evite usar os campos de variáveis comuns para armazená-las. Publique a configuração já autorizada do ambiente com os vínculos específicos do ensaio.

## Iniciar e validar na janela do ensaio

Os comandos a seguir iniciam o endpoint de teste. A execução requer o operador autorizado na VM e a porta 47532 livre. O roteiro confirma que o socket pertence ao PID do emissor antes de abrir o túnel. A unidade do túnel valida a configuração do ngrok com o usuário isolado e é encerrada se o laboratório parar.

```sh
(
set -eu
test -z "$(sudo ss -Hlnpt 'sport = :47532')"
sudo systemd-analyze verify /etc/systemd/system/monitoria-audit-synthetic.service \
  /etc/systemd/system/monitoria-audit-ngrok.service
sudo systemctl daemon-reload
sudo systemctl start monitoria-audit-synthetic.service
sudo systemctl is-active --quiet monitoria-audit-synthetic.service
PID=$(sudo systemctl show -p MainPID --value monitoria-audit-synthetic.service)
test "$PID" -gt 0
READY=
for ATTEMPT in 1 2 3 4 5; do
  LISTENER=$(sudo ss -Hlnpt 'sport = :47532')
  if printf '%s\n' "$LISTENER" | awk -v pid="$PID" '
    $4 == "127.0.0.1:47532" && index($0, "pid=" pid ",") { found++ }
    END { exit !(NR == 1 && found == 1) }
  '; then
    READY=yes
    break
  fi
  sleep 1
done
if [ "$READY" != yes ]; then
  printf '%s\n' 'O listener de loopback do emissor não foi confirmado.' >&2
  exit 1
fi
sudo systemctl start monitoria-audit-ngrok.service
sudo systemctl show -p ActiveState -p SubState -p ExecMainStatus \
  monitoria-audit-synthetic.service monitoria-audit-ngrok.service
ss -ltn '( sport = :80 or sport = :443 or sport = :47532 or sport = :4040 )'
)

LAB=https://voting-immovable-sprout.ngrok-free.dev
RUN=ffeb4b21-e684-47db-aeba-13c99aba4b69
curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' "$LAB/"
curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' \
  "$LAB/audit-synthetic/$RUN/state/status"
```

Confirme `404` na raiz, `401` na consulta ao broker sem credencial e somente `127.0.0.1:47532` entre os listeners verificados. Se o subshell interromper com erro, resolva antes de executar as sondas. Em uma retomada, pare as duas unidades antes de repetir a verificação da porta com o mesmo estado. Depois execute `check`, A e B em duas tarefas Cloud distintas, com o mesmo SHA e os mesmos vínculos. C confirma a releitura após a rotação. Registre somente os IDs das tarefas e os vereditos. A fase A do worker usa o protocolo OAuth via HTTP. O retorno pelo navegador hospedado é uma verificação separada e precisa ser observado antes de considerar a homologação completa. [Roteiro das duas tarefas](AUDITORIA-CLOUD-HOMOLOGACAO.md#executar-em-duas-tarefas)

## Encerrar

```sh
sudo systemctl stop monitoria-audit-ngrok.service monitoria-audit-synthetic.service
```

Após confirmar o resultado do ensaio, revogue o Authtoken dedicado no painel, retire os vínculos do ambiente e descarte as credenciais e o estado sintético conforme a retenção aprovada. Nenhum serviço precisa ficar habilitado no boot.
