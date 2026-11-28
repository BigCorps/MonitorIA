# MonitorIA Agent 1.0.8 — assinatura temporária com runners públicos (Windows 24/7)

A campanha usa as credenciais SSL.com e Ed25519 que **já estão no repositório principal** `BigCorps/MonitorIA`. A 1.0.7 assinada (`rc-v107-0bfed228f1ce-windows-247`, SHA-256 `7fd79378f370066eff2b00057e71229fc3f7c0ffb8a4fdbcc08a814a29bb8da2`) é o baseline imutável. O token já existente `MONITORIA_DOWNLOADS_PUBLISH_TOKEN` cria somente uma **release Draft** no Downloads; nunca torna público o novo instalador automaticamente.

## Limites

- Branch: `codex/agent-v108-rtmp-local`, versão Windows 24/7 exclusivamente.
- Workflow: `release-agent-v106-store-prep.yml` com `windows_247_only=true`, manual e executado por `BigCorps`.
- Jobs Linux, Android e Store não são executados.
- Binário compilado, assinado com eSigner e verificado via upgrade nativo da 1.0.6 compat1 e da 1.0.7, incluindo fallback Node/Bun.
- O navegador/Agent e migração do backend 1.0.8 são mudanças independentes. **Não aplique a migration e não exponha o fluxo ao usuário enquanto não estiverem revisados e integrados à main.**
- Nunca usar o workflow `build-monitoria-v108-windows-draft.yml` no Downloads com os secrets ausentes, nem copiar esses secrets para o repositório público apenas para essa campanha.

**Alerta:** tornar o repositório MonitorIA público expõe conteúdo e histórico, e alterar a visibilidade depois não revoga clones e cópias. Conferir previamente se não há segredos acidentalmente versionados. A conta proprietária autorizou previamente uma publicação temporária apenas para gerar candidatos. Não instalar ou publicar sem verificação.

## Execução com GitHub CLI autenticado, no PowerShell

Somente após confirmar que a PR desta campanha foi integrada à branch `codex/agent-v108-rtmp-local`:

```powershell
$repo = "BigCorps/MonitorIA"
$workflow = "release-agent-v106-store-prep.yml"
$runId = $null

try {
    gh repo edit $repo --visibility public --accept-visibility-change-consequences
    if ($LASTEXITCODE -ne 0) { throw "Erro ao alterar visibilidade para public." }

    $dispatch = gh workflow run $workflow --repo $repo --ref codex/agent-v108-rtmp-local -f windows_247_only=true 2>&1 | Out-String
    $dispatchExit = $LASTEXITCODE
    Write-Host $dispatch
    if ($dispatchExit -ne 0) { throw "Não foi possível iniciar a campanha." }

    $match = [regex]::Match($dispatch, "/actions/runs/(\d+)")
    if (-not $match.Success) { throw "Execução criada sem link; confirme manualmente a listagem do workflow." }
    $runId = $match.Groups[1].Value
    Write-Host "RUN_ID=$runId"

    do {
        $run = gh run view $runId --repo $repo --json status,conclusion | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0) { throw "Falha ao consultar run." }
        Write-Host "Status: $($run.status)"
        if ($run.status -eq "completed") {
            Write-Host "Resultado final: $($run.conclusion)"
            break
        }
        Start-Sleep -Seconds 15
    } while ($true)
} finally {
    gh repo edit $repo --visibility private --accept-visibility-change-consequences
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "CRÍTICO: a visibilidade PRIVATE precisa ser restaurada manualmente!"
    }
    gh repo view $repo --json visibility --jq .visibility
    if ($runId) { Write-Host "RUN_ID=$runId" }
}
```

Não feche o PowerShell durante a execução. Se a sessão cair, reverta a visibilidade imediatamente pelo GitHub. A criação de Draft espera o repositório ainda estar público (ou autorizar o owner, conforme guardas), não o retorne a privado durante a execução.

## Conferência do resultado

O tag da RC terá o formato `rc-v108-<source-sha12>-windows-247` (a fusão da PR muda o commit). O Draft no Downloads conterá `MonitorIA-Setup.exe`, `RELEASE-MANIFEST.json`, `SHA256SUMS.txt`, `SHA256SUMS.sig`, `RELEASE-PUBLIC-KEY.pem`, cuja integridade é validada no workflow.

O Draft é acessível a mantenedores, não a clientes. Baixe como mantenedor:

```powershell
gh release list --repo BigCorps/MonitorIA-Downloads --limit 20
gh release download TAG_DA_RC --repo BigCorps/MonitorIA-Downloads --pattern "MonitorIA-Setup.exe" --dir ".\MonitorIA-108-homologacao"
Get-AuthenticodeSignature ".\MonitorIA-108-homologacao\MonitorIA-Setup.exe"
Get-FileHash ".\MonitorIA-108-homologacao\MonitorIA-Setup.exe" -Algorithm SHA256
```

**Antes de instalar no cliente:** salvar o estado privado de `%ProgramData%\MonitorIA`, preservar fila e pareamento, conferir o hash do Draft e só então atualizar a edição 24/7 sobre a versão anterior, sem desinstalar. Reverter para 1.0.7 assinada ou 1.0.6 compat1 se necessário; nunca eliminar a pasta de dados no teste.

## Backend

A migration `20261125180000_agent_rtmp_setup.sql` e as rotas da 1.0.8 precisam estar na produção do painel antes da homologação completa. A assinatura do EXE **não** autoriza merge na main, migração de banco ou publicação geral. Separar o gate de backend e o teste físico com a Intelbras Mibo.
