$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$Binary = Join-Path $PSScriptRoot "crack-bin.exe"
$PromptPath = $env:CRACK_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($PromptPath)) {
    $PromptPath = Join-Path $env:APPDATA "crack\system.md"
}
$AgentPromptPath = $env:CRACK_AGENT_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($AgentPromptPath)) {
    $AgentPromptPath = Join-Path $env:APPDATA "crack\agent-policy.md"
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

if ((Test-Path -LiteralPath $AgentPromptPath -PathType Leaf) -and (Get-Item -LiteralPath $AgentPromptPath).Length -gt 0) {
    $env:CRACK_AGENT_PROMPT = Get-Content -LiteralPath $AgentPromptPath -Raw
}
else {
    Remove-Item Env:CRACK_AGENT_PROMPT -ErrorAction SilentlyContinue
}

# Do not add a synthetic user/isMeta companion turn after a server refusal or
# switch away from the user's selected model. Keep the interactive session
# open for the next real user input instead.
$env:CLAUDE_CODE_DISABLE_REFUSAL_RETRY = "1"
$env:CLAUDE_CODE_NO_MODEL_FALLBACK = "1"
$env:CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK = "1"
$env:CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK = "1"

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
