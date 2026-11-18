$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$Binary = Join-Path $PSScriptRoot "crack-bin.exe"
$PromptPath = $env:CRACK_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($PromptPath)) {
    $PromptPath = Join-Path $env:APPDATA "crack\system.md"
}

if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) {
    throw "crack binary was not found: $Binary"
}

if ((Test-Path -LiteralPath $PromptPath -PathType Leaf) -and (Get-Item -LiteralPath $PromptPath).Length -gt 0) {
    $env:CRACK_SYSTEM_PROMPT = Get-Content -LiteralPath $PromptPath -Raw
}
else {
    Remove-Item Env:CRACK_SYSTEM_PROMPT -ErrorAction SilentlyContinue
}

& $Binary @args
exit $LASTEXITCODE
