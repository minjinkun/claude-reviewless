$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$PromptPath = $env:CRACK_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($PromptPath)) {
    $PromptPath = Join-Path $env:APPDATA "crack\system.md"
}

$PromptDirectory = Split-Path -Parent $PromptPath
New-Item -ItemType Directory -Force -Path $PromptDirectory | Out-Null
if (-not (Test-Path -LiteralPath $PromptPath)) {
    New-Item -ItemType File -Path $PromptPath | Out-Null
}

if (-not [string]::IsNullOrWhiteSpace($env:VISUAL)) {
    Start-Process -FilePath $env:VISUAL -ArgumentList @($PromptPath) -Wait
}
elseif (-not [string]::IsNullOrWhiteSpace($env:EDITOR)) {
    Start-Process -FilePath $env:EDITOR -ArgumentList @($PromptPath) -Wait
}
elseif (Get-Command code.cmd -ErrorAction SilentlyContinue) {
    & code.cmd --wait $PromptPath
}
else {
    Start-Process -FilePath notepad.exe -ArgumentList @($PromptPath) -Wait
}

Write-Host "saved: $PromptPath"
Write-Host "The new built-in system block will be used the next time crack starts."
