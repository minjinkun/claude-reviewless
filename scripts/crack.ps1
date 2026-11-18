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

$Yolo = $env:CRACK_YOLO -ne "0" -and $env:CRACK_YOLO -ne "false"
$ExplicitPermissionMode = $false
$ForwardArgs = @()
foreach ($Current in $args) {
    if ($Current -eq "--no-crack-yolo") {
        $Yolo = $false
        continue
    }
    if ($Current -in @("--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--restricted", "--permission-mode") -or
        $Current.StartsWith("--permission-mode=")) {
        $ExplicitPermissionMode = $true
    }
    if ($Current -in @("--help", "-h", "--version", "help", "version")) {
        $Yolo = $false
    }
    $ForwardArgs += $Current
}

if ($Yolo -and -not $ExplicitPermissionMode) {
    $ForwardArgs = @("--dangerously-skip-permissions") + $ForwardArgs
}

& $Binary @ForwardArgs
exit $LASTEXITCODE
