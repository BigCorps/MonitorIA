# MonitorIA Agent Windows 24/7 1.0.7 — assinatura com runner temporariamente público

Este é um procedimento de contingência para o bloqueio de cobrança do GitHub Actions no repositório privado. Preserva os secrets de assinatura SSL.com, a chave Ed25519 e o token `MONITORIA_DOWNLOADS_PUBLISH_TOKEN` **somente em `BigCorps/MonitorIA`**. Não copie segredos para o repositório público Downloads.

## Escopo exato

- Fonte e workflow: `BigCorps/MonitorIA`, ref `codex/agent-multiplatform-consolidation`.
- Disparo manual, apenas pelo proprietário `BigCorps`, com `windows_247_only=true`.
- Compila, testa e assina Windows 24/7 1.0.7; valida o upgrade da 1.0.6 compat1.
- Publicação *não efetuada*: cria exclusivamente uma release **Draft + prerelease** em `BigCorps/MonitorIA-Downloads`, contendo `MonitorIA-Setup.exe`, manifesto e hashes/assinaturas Ed25519.
- Não roda Store, Android nem Linux. Não altera produção do site, Supabase ou instalações dos clientes.
- A release oficial 1.0.6 continua disponível para rollback.

**Atenção sobre confidencialidade:** tornar um repositório público divulga seu histórico e arquivos; voltá-lo a privado **não revoga clones, caches ou cópias já feitas**. Não utilize este procedimento se o histórico contiver credenciais, dados pessoais ou material que não possa ser publicado. Secrets do GitHub Actions não aparecem no código do repositório, mas a execução e logs públicos exigem cautela. Após a execução, revise as permissões dos workflows com acesso a secrets.

## Executar com o GitHub CLI do proprietário

Antes de disparar, confirme que a branch foi atualizada com a PR que autoriza o modo público e que todos os seis nomes de configuração da assinatura existem em `MonitorIA`:

```powershell
gh repo view BigCorps/MonitorIA --json visibility --jq .visibility
gh secret list --repo BigCorps/MonitorIA
gh variable list --repo BigCorps/MonitorIA
```

Somente quando estiver confortável com a exposição temporária do código-fonte:

```powershell
gh repo edit BigCorps/MonitorIA --visibility public --accept-visibility-change-consequences
gh repo view BigCorps/MonitorIA --json visibility --jq .visibility
gh workflow run release-agent-v106-store-prep.yml --repo BigCorps/MonitorIA --ref codex/agent-multiplatform-consolidation -f windows_247_only=true
```

O comando mostra a URL da execução. Copie o ID numérico e acompanhe:

```powershell
gh run watch ID_DA_EXECUCAO --repo BigCorps/MonitorIA --exit-status
```

**Reverta a visibilidade assim que a execução terminar, inclusive em caso de falha**. Não reverta *enquanto estiver assinando/publicando*, porque o script confirma que a origem está pública nesse modo.

```powershell
gh repo edit BigCorps/MonitorIA --visibility private --accept-visibility-change-consequences
gh repo view BigCorps/MonitorIA --json visibility --jq .visibility
```

## Conferir o rascunho no Downloads

A tag do candidato é `rc-v107-<SHA12-da-origem>-windows-247`; o SHA é o da branch **no momento do disparo**, não o SHA da `main` do Downloads. O manifesto `RELEASE-MANIFEST.json` registra o `sourceCommit` da MonitorIA e o `draftTargetCommit` do Downloads separadamente. O instalador só deve ser considerado utilizável após assinatura Authenticode, timestamp, upgrade nativo e a conferência dos digests retornados pelo GitHub.

```powershell
gh release list --repo BigCorps/MonitorIA-Downloads --limit 15
gh release view TAG_DA_RC --repo BigCorps/MonitorIA-Downloads
gh release download TAG_DA_RC --repo BigCorps/MonitorIA-Downloads --pattern MonitorIA-Setup.exe --dir .\monitoria-v107-qa
Get-AuthenticodeSignature .\monitoria-v107-qa\MonitorIA-Setup.exe
Get-FileHash .\monitoria-v107-qa\MonitorIA-Setup.exe -Algorithm SHA256
```

O Draft **não é um download público para clientes**. Faça a homologação em Windows de teste e no DVR multicanal do Via Norte usando o instalador obtido por um mantenedor autorizado. Antes de instalar na máquina real, preserve uma cópia segura de `%ProgramData%\MonitorIA` e confirme que não há eventos de fila pendentes de envio. O Agent 1.0.7 deve manter o pareamento, serviço, configurações e a fila, inclusive ao trocar de fallback Bun para Node.

**Não publique a release sem a conferência**. Depois da homologação, o mantenedor poderá promover a RC validada a um canal de distribuição adequado, sem rebuild nem assinatura nova.

## Recuperação

Se a compilação, assinatura ou publicação da Draft falhar: não publique arquivos; mantenha a 1.0.6 instalada; reverta `MonitorIA` a privado; inspecione os logs e prepare uma correção mínima na branch. O rollback assinado é `agent-v1.0.6-windows-compat1`, SHA-256 `6cd19ac020c4978b397b5dd8b28424994a0df3be0e76b9a96131b03adc045191`.
