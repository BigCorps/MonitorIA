# Proposta de laboratório OAuth na vm-monitoria-cloud-01

Para o ensaio atual, use o [laboratório via ngrok](AUDITORIA-SINTETICA-NGROK.md). A proposta abaixo fica como referência para uma eventual instalação com proxy próprio.

**Hostname proposto** `audit-synthetic.monitoria.cam`. O hostname não resolveu no teste DNS. Confirme no painel da VM o IPv4 público atual antes de criar o registro A. Configure AAAA só se o host e o HTTPS estiverem servindo IPv6. Use esse hostname para o laboratório e mantenha os nomes e as rotas atuais da MonitorIA separados.

O domínio principal `monitoria.cam` respondeu através da Vercel. Esse teste não identifica o proxy ou o certificado da VM. Se a VM já tiver Nginx, Caddy ou Traefik em 443, aproveite o mesmo proxy e crie um virtual host dedicado por SNI. Reutilize o certificado **somente** se a verificação do SAN aceitar `audit-synthetic.monitoria.cam`. Caso contrário, use o mecanismo ACME já operado para emitir um certificado específico. DNS-01 é uma opção quando já existe automação autorizada no DNS, sem mudança no listener 80. Caso a VM não tenha proxy em 443, a opção é uma instância leve de proxy dedicada no mesmo host, sujeita ao exame das portas e às regras atuais. Não substituir a configuração da Vercel nem tentar exportar seu certificado para a VM.

## Leitura prévia na VM

O operador pode executar estes comandos de inventário após aprovar a conexão. A lista de rede é limitada às portas relevantes. Nenhum comando desta seção modifica o host.

```sh
hostnamectl --static
systemctl --version
sudo ss -ltnp '( sport = :80 or sport = :443 or sport = :47532 )'
systemctl is-active nginx caddy traefik
df -h /var/lib
getent passwd monitoria-audit-lab
```

Se houver certificado existente, teste o arquivo **público** do certificado indicado pelo operador. Um sucesso neste comando é pré-condição para usá-lo no vhost.

```sh
sudo openssl x509 -in /CAMINHO/APROVADO/fullchain.pem -noout -checkhost audit-synthetic.monitoria.cam
```

## Serviço proposto, após aprovação

Um serviço independente escuta apenas em `127.0.0.1:47532`. O proxy encaminha só o prefixo `/audit-synthetic/<RUN_ID>/` do novo hostname. A porta 47532 não é exposta externamente. O callback OAuth do worker permanece `http://127.0.0.1:47531/callback` no Codex, separado do listener na VM.

- Usuário de serviço `monitoria-audit-lab`, sem login, e caixa de estado `/var/lib/monitoria-audit-synthetic` com modo 0700.
- `CPUQuota=15%` de uma CPU, `MemoryMax=128M`, `TasksMax=16` e janela temporária de duas horas.
- SQLite dedicado, com teto de 32 MiB para a base. Reserve margem para o journal e limite cada arquivo servido pelo processo a 64 MiB. O broker mantém apenas estados do ensaio, sem MP4 ou Supabase.
- HTTPS autenticado por duas credenciais sintéticas distintas. A chave de cifragem permanece com os executores Cloud. Nenhuma tarefa ganha acesso SSH ou a outros caminhos no host.
- Restringir o acesso ao próprio hostname e prefixo, com limite de conexões. O serviço também verifica o prazo do ensaio. Programar a retirada do vhost e o descarte do banco e dos segredos após a prova.

### Comandos de instalação dirigidos ao laboratório

Os comandos abaixo pressupõem aprovação, usuário exclusivo ainda inexistente, portas livres, a revisão deste PR disponível para leitura em `CHECKOUT` e um arquivo `CONFIG_PRIVADA` preparado pelo operador fora do repositório com modo 0600. Confira se o hostname da VM corresponde ao alvo antes de executar. Preserve arquivos existentes se algum nome já estiver em uso.

```sh
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin monitoria-audit-lab
sudo install -d -m 0755 -o root -g root /opt/monitoria-audit-synthetic
sudo install -d -m 0700 -o root -g root /etc/monitoria-audit-synthetic
sudo install -m 0644 "$CHECKOUT/scripts/video_audit_client.py" \
    "$CHECKOUT/scripts/video_audit_synthetic_service.py" /opt/monitoria-audit-synthetic/
sudo install -m 0600 -o root -g root "$CONFIG_PRIVADA" /etc/monitoria-audit-synthetic/service.json
sudo install -m 0644 "$CHECKOUT/docs/operations/examples/monitoria-audit-synthetic.service" \
    /etc/systemd/system/monitoria-audit-synthetic.service
sudo systemd-analyze verify /etc/systemd/system/monitoria-audit-synthetic.service
sudo systemctl daemon-reload
sudo systemctl start monitoria-audit-synthetic.service
sudo systemctl is-active monitoria-audit-synthetic.service
sudo ss -ltn '( sport = :47532 )'
```

No JSON privado use `origin=https://audit-synthetic.monitoria.cam`, `approved_host=audit-synthetic.monitoria.cam`, `port=47532`, `path=/var/lib/monitoria-audit-synthetic`, os UUIDs do ensaio e o mesmo `client_id` dos workers. Defina `expires` como epoch Unix de no máximo duas horas após o início planejado, mantenha `first_access_ttl=10` e `access_ttl=1800`. Provisione `client_secret` e `broker_token` independentes no arquivo privado. O systemd entrega a configuração pelo conjunto de credenciais via stdin. A chave `MONITORIA_SYNTHETIC_VAULT_KEY` fica fora do host. [Formato do JSON e variáveis do Codex](AUDITORIA-CLOUD-HOMOLOGACAO.md)

### Exemplo de integração com Nginx, se for o proxy existente

Use o [modelo de vhost](examples/audit-synthetic.monitoria.cam.nginx.conf) somente com Nginx. Preencha `<RUN_ID>`, `<CERTIFICADO>` e `<CHAVE_DO_CERTIFICADO>`. Instale no mecanismo de includes que a VM já usa, com nome exclusivo. Verifique o diff do vhost e mantenha o vhost atual da MonitorIA intacto. Após revisão, o operador pode executar:

```sh
sudo nginx -t && sudo systemctl reload nginx
openssl s_client -connect audit-synthetic.monitoria.cam:443 \
    -servername audit-synthetic.monitoria.cam -verify_hostname audit-synthetic.monitoria.cam \
    -verify_return_error </dev/null
```

Se o proxy existente for Caddy ou Traefik, aplicar o mesmo host, prefixo e upstream na configuração própria e validar com a ferramenta já usada pelo operador. Depois do HTTPS, executar `check` no ambiente **MonitorIA Auditoria** com Network Secret autorizado apenas para o hostname do laboratório. Prosseguir A e B em tarefas separadas quando o broker retornar autenticação válida.

Na retirada, pare somente `monitoria-audit-synthetic.service`, retire só o include do laboratório, teste e recarregue o proxy e remova apenas o registro DNS do laboratório. Depois do descarte dos dados sintéticos e da revogação dos vínculos, confira que a porta local fechou e que o domínio principal responde como antes. Nada deste procedimento ativa a produção ou autoriza acesso à Unidade 1 da Bom Preço.
