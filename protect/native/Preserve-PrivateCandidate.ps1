# Access-controlled draft release. No public release, overwrite, tag promotion or Blob.
param([Parameter(Mandatory=$true)][ValidateSet('reserve','preserve','approve')][string]$Mode,[Parameter(Mandatory=$true)][string]$BuildDirectory,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{40}$')][string]$ApprovedSourceSha)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:GITHUB_REPOSITORY -ne 'BigCorps/MonitorIA' -or $env:GITHUB_REF -ne 'refs/heads/feature/protect-1.1.0-native-store' -or $ApprovedSourceSha -notmatch '^[a-f0-9]{40}$' -or -not $env:GH_TOKEN){throw 'Private manual candidate gate required.'}
$repo=$env:GITHUB_REPOSITORY
$tag='protect-native-1.1.0-private-qa-r3'
function Invoke-Gh([string[]]$Arguments){
    $result=& gh @Arguments
    if($LASTEXITCODE -ne 0){throw 'GitHub draft operation failed; inspect private draft before retrying.'}
    return $result
}
function Assert-Private {
    $private=Invoke-Gh @('api',"repos/$repo",'--jq','.private')
    if(($private -join '').Trim() -ne 'true'){throw 'Repository is not private.'}
}
function Read-Draft {
    $draft=Invoke-Gh @('release','view',$tag,'--repo',$repo,'--json','isDraft,isPrerelease,tagName,targetCommitish,url,assets')|ConvertFrom-Json
    if(-not $draft.isDraft -or -not $draft.isPrerelease -or $draft.tagName -ne $tag -or $draft.targetCommitish -ne $ApprovedSourceSha){throw 'Unexpected draft release identity.'}
    return $draft
}
Assert-Private
$root=[IO.Path]::GetFullPath($BuildDirectory)
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
if(-not $root.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase)){throw 'Isolated TEMP required.'}
if($Mode -eq 'reserve'){
    # List every release tag, including drafts, then match exactly in PowerShell.
    # No nested quotation marks in arguments passed to gh.exe on Windows PS 5.1.
    $tags=@(Invoke-Gh @('api',"repos/$repo/releases",'--paginate','--jq','.[].tag_name'))
    if($tags -contains $tag){throw 'Private candidate draft already exists. Recover it; do not sign twice.'}
    $null=Invoke-Gh @('release','create',$tag,'--repo',$repo,'--draft','--prerelease','--target',$ApprovedSourceSha,'--title','Protect 1.1.0 R3 - HOMOLOGACAO PRIVADA - NAO PUBLICAR','--notes',"Internal signed test candidate. Source $ApprovedSourceSha. Never publish this draft. Package approval and field testing pending.")
    $draft=Read-Draft
    if(@($draft.assets).Count -ne 0){throw 'Draft is not empty.'}
    Write-Host "PASS: private draft reserved: $($draft.url)"
    return
}
$signed=Join-Path $root 'signed-qa'
$manifestFile=Join-Path $signed 'signed-payload-manifest.json'
$reportFile=Join-Path $signed 'SIGNED-CANDIDATE.json'
$report=Get-Content -LiteralPath $reportFile -Raw | ConvertFrom-Json
$manifest=Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
if($report.sourceCommit -ne $ApprovedSourceSha -or $manifest.sourceCommit -ne $ApprovedSourceSha -or $report.distributionApproved -ne $false -or $manifest.distributionApproved -ne $false -or $report.syntheticQA -ne 'pending' -or $report.signerThumbprint -notmatch '^[a-fA-F0-9]{40}$' -or $manifest.signerThumbprint -ine $report.signerThumbprint -or @($report.files).Count -ne 2){throw 'Signed candidate metadata invalid.'}
$paths=@{}
foreach($name in @('MonitorIA-Protect-1.1.0-Setup.exe','MonitorIA-Protect-Store-Setup.exe')){
    $entry=@($report.files|Where-Object{$_.name -ceq $name})
    if($entry.Count -ne 1){throw 'Missing candidate entry.'}
    $file=Get-Item -LiteralPath (Join-Path (Join-Path $signed 'installers') $name)
    $sig=Get-AuthenticodeSignature -LiteralPath $file.FullName
    if($file.Length -ne $entry[0].bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $entry[0].sha256 -or $sig.Status -ne 'Valid' -or -not $sig.TimeStamperCertificate -or $sig.SignerCertificate.Thumbprint -ine $report.signerThumbprint){throw "Invalid signed installer: $name"}
    $paths[$name]=$file.FullName
}
$paths['signed-payload-manifest.json']=$manifestFile
$paths['SIGNED-CANDIDATE.json']=$reportFile
$draft=Read-Draft
if($Mode -eq 'preserve'){
    if(@($draft.assets).Count -ne 0){throw 'Draft already contains assets. Never overwrite.'}
    foreach($name in @($paths.Keys|Sort-Object)){
        Assert-Private
        $null=Invoke-Gh @('release','upload',$tag,$paths[$name],'--repo',$repo)
    }
}
# Verify exact remote bytes after preservation, and again before approving.
$draft=Read-Draft
if(@($draft.assets).Count -ne $paths.Count){throw 'Draft asset count mismatch.'}
$verify=Join-Path $root ('verify-private-'+[Guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $verify
try{
    foreach($name in @($paths.Keys|Sort-Object)){
        $null=Invoke-Gh @('release','download',$tag,'--repo',$repo,'--pattern',$name,'--dir',$verify)
        if((Get-FileHash -LiteralPath (Join-Path $verify $name) -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $paths[$name] -Algorithm SHA256).Hash){throw "Remote hash mismatch: $name"}
    }
}finally{Remove-Item -LiteralPath $verify -Recurse -Force}
if($Mode -eq 'approve'){
    # This mode is called only after the separate signed runtime QA step succeeds.
    # No commercial or field release authorization.
    $report.syntheticQA='passed'
    $report|Add-Member -NotePropertyName workflowRun -NotePropertyValue $env:GITHUB_RUN_ID
    $approved=Join-Path $signed 'SIGNED-QA.json'
    $report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $approved -Encoding UTF8
    Assert-Private
    $null=Invoke-Gh @('release','upload',$tag,$approved,'--repo',$repo)
    $final=Read-Draft
    if(@($final.assets).Count -ne 5 -or -not($final.assets|Where-Object{$_.name -eq 'SIGNED-QA.json'})){throw 'QA record missing from draft.'}
    Write-Host "PASS: signed synthetic QA approved, private draft only: $($final.url)"
}else{
    Write-Host "PASS: all candidate assets downloaded and hashes verified in private draft: $($draft.url)"
}
