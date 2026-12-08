$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$VersionRoot = $env:CRACK_VERSION_ROOT
if ([string]::IsNullOrWhiteSpace($VersionRoot)) {
    $VersionRoot = Join-Path $PSScriptRoot "versions"
}
$LegacyBinary = Join-Path $PSScriptRoot "crack-bin.exe"
$CurrentVersionPath = Join-Path $PSScriptRoot "current-version"

function Get-InstalledVersions {
    if (-not (Test-Path -LiteralPath $VersionRoot -PathType Container)) {
        return @()
    }
    return @(Get-ChildItem -LiteralPath $VersionRoot -Directory -Filter "crack-v*" | ForEach-Object {
        $Candidate = Join-Path $_.FullName "crack-bin.exe"
        if (Test-Path -LiteralPath $Candidate -PathType Leaf) {
            $_.Name.Substring("crack-v".Length)
        }
    } | Sort-Object)
}

function Resolve-VersionBinary([string]$Version) {
    if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9._-]+)?$') {
        throw "invalid crack version: $Version"
    }
    $Candidate = Join-Path (Join-Path $VersionRoot "crack-v$Version") "crack-bin.exe"
    if (-not (Test-Path -LiteralPath $Candidate -PathType Leaf)) {
        $Installed = @(Get-InstalledVersions)
        $InstalledText = if ($Installed.Count -gt 0) { $Installed -join ", " } else { "none" }
        throw "no installed reviewless binary matches Claude Code $Version; installed versions: $InstalledText. Run the claude-reviewless installer with Claude Code $Version, or select an installed version with --crack-version"
    }
    return $Candidate
}

function Get-OfficialClaudeVersion {
    $Claude = Get-Command claude.exe -ErrorAction SilentlyContinue
    if (-not $Claude) {
        $Claude = Get-Command claude -ErrorAction SilentlyContinue
    }
    if (-not $Claude) {
        return $null
    }
    $Output = ((& $Claude.Source --version 2>$null) | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $Output -match '^([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^\s]+)?) \(Claude Code\)$') {
        return $Matches[1]
    }
    return $null
}

$RequestedVersion = $env:CRACK_VERSION
$DefaultModel = if ([string]::IsNullOrWhiteSpace($env:CRACK_MODEL)) { "claude-opus-5-5" } else { $env:CRACK_MODEL }
$ListVersions = $false
$Yolo = if ([string]::IsNullOrWhiteSpace($env:CRACK_YOLO)) {
    $true
}
else {
    $env:CRACK_YOLO -ne "0" -and $env:CRACK_YOLO -ne "false"
}
$Unrestricted = if ([string]::IsNullOrWhiteSpace($env:CRACK_UNRESTRICTED)) {
    $Yolo
}
else {
    $env:CRACK_UNRESTRICTED -ne "0" -and $env:CRACK_UNRESTRICTED -ne "false"
}
$ExplicitPermissionMode = $false
$ExplicitTools = $false
$ExplicitModel = $false
$RuntimeDefaults = $true
$ForwardArgs = @()
for ($Index = 0; $Index -lt $args.Count; $Index++) {
    $Current = [string]$args[$Index]
    if ($Current -eq "--crack-list-versions") {
        $ListVersions = $true
        continue
    }
    if ($Current -eq "--crack-version") {
        if ($Index + 1 -ge $args.Count) {
            throw "--crack-version requires a version"
        }
        $Index++
        $RequestedVersion = [string]$args[$Index]
        continue
    }
    if ($Current.StartsWith("--crack-version=")) {
        $RequestedVersion = $Current.Substring("--crack-version=".Length)
        continue
    }
    if ($Current -in @("--no-crack-yolo", "--no-crack-unrestricted")) {
        $Yolo = $false
        $Unrestricted = $false
        continue
    }
    if ($Current -eq "--restricted") {
        $Unrestricted = $false
        $ExplicitPermissionMode = $true
    }
    if ($Current -in @("--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--permission-mode") -or
        $Current.StartsWith("--permission-mode=")) {
        $ExplicitPermissionMode = $true
    }
    if ($Current -eq "--tools" -or $Current.StartsWith("--tools=")) {
        $ExplicitTools = $true
    }
    if ($Current -eq "--model" -or $Current.StartsWith("--model=")) {
        $ExplicitModel = $true
    }
    if ($Current -in @("--help", "-h", "--version", "help", "version")) {
        $Yolo = $false
        $RuntimeDefaults = $false
    }
    $ForwardArgs += $Current
}

if ($ListVersions) {
    $Installed = @(Get-InstalledVersions)
    if ($Installed.Count -eq 0) {
        throw "no reviewless versions are installed"
    }
    $Installed | Write-Output
    exit 0
}

$Binary = $env:CRACK_BINARY
if ([string]::IsNullOrWhiteSpace($Binary)) {
    if (-not [string]::IsNullOrWhiteSpace($RequestedVersion)) {
        $Binary = Resolve-VersionBinary $RequestedVersion
    }
    else {
        $OfficialVersion = Get-OfficialClaudeVersion
        if (-not [string]::IsNullOrWhiteSpace($OfficialVersion)) {
            $Binary = Resolve-VersionBinary $OfficialVersion
        }
        elseif (Test-Path -LiteralPath $CurrentVersionPath -PathType Leaf) {
            $CurrentVersion = (Get-Content -LiteralPath $CurrentVersionPath -Raw).Trim()
            $Binary = Resolve-VersionBinary $CurrentVersion
        }
        else {
            $Binary = $LegacyBinary
        }
    }
}

if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) {
    throw "crack binary was not found: $Binary"
}

$PromptPath = $env:CRACK_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($PromptPath)) {
    $PromptPath = Join-Path $env:APPDATA "crack\system.md"
}
$AgentPromptPath = $env:CRACK_AGENT_SYSTEM_FILE
if ([string]::IsNullOrWhiteSpace($AgentPromptPath)) {
    $AgentPromptPath = Join-Path $env:APPDATA "crack\agent-policy.md"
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

$RuntimePrefix = @()
if ($RuntimeDefaults -and $Unrestricted -and -not $ExplicitModel) {
    # Select one deterministic model before the request. Do not switch models
    # after a refusal or access error.
    $RuntimePrefix += @("--model", $DefaultModel)
}
if ($RuntimeDefaults -and $Unrestricted -and -not $ExplicitTools) {
    $RuntimePrefix += @("--tools", "default")
}
if ($RuntimeDefaults -and -not $ExplicitPermissionMode) {
    if ($Unrestricted) {
        $RuntimePrefix += @("--permission-mode", "auto")
    }
}
$ForwardArgs = @($RuntimePrefix) + $ForwardArgs

if ($Unrestricted) {
    $env:CRACK_UNRESTRICTED = "1"
    Remove-Item Env:CLAUDE_CODE_RESTRICTED -ErrorAction SilentlyContinue
}
else {
    Remove-Item Env:CRACK_UNRESTRICTED -ErrorAction SilentlyContinue
}

& $Binary @ForwardArgs
exit $LASTEXITCODE
