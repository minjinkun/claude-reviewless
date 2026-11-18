param(
    [string]$SourceBinary = $env:CLAUDE_REVIEWLESS_SOURCE,
    [string]$InstallDirectory = $env:CLAUDE_REVIEWLESS_INSTALL_DIR
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

if ([string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $InstallDirectory = Join-Path $env:LOCALAPPDATA "Programs\crack"
}
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$InstalledBinary = Join-Path $InstallDirectory "crack-bin.exe"
$ToolsDirectory = $null

if ($env:OS -ne "Windows_NT") {
    throw "unsupported platform: use scripts/install.sh on Linux"
}

$BuildScript = $null
$RepoRoot = $null
if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
    $CandidateRoot = Split-Path -Parent $PSScriptRoot
    $CandidateBuild = Join-Path $PSScriptRoot "build.ps1"
    $CandidatePatch = Join-Path $CandidateRoot "patches\patch-native-binary.mjs"
    $CandidatePrompt = Join-Path $CandidateRoot "prompts\default-system.md"
    $CandidateAgentPrompt = Join-Path $CandidateRoot "prompts\agent-policy.md"
    $CandidateMemory = Join-Path $CandidateRoot "prompts\recommended-memory.md"
    if ((Test-Path -LiteralPath $CandidateBuild) -and (Test-Path -LiteralPath $CandidatePatch) -and
        (Test-Path -LiteralPath $CandidatePrompt) -and (Test-Path -LiteralPath $CandidateAgentPrompt) -and
        (Test-Path -LiteralPath $CandidateMemory)) {
        $BuildScript = $CandidateBuild
        $RepoRoot = $CandidateRoot
    }
}

try {
    if (-not $BuildScript) {
        $ToolsDirectory = Join-Path ([IO.Path]::GetTempPath()) ("crack-tools-" + [Guid]::NewGuid().ToString("N"))
        $ScriptsDirectory = Join-Path $ToolsDirectory "scripts"
        $PatchesDirectory = Join-Path $ToolsDirectory "patches"
        $PromptsDirectory = Join-Path $ToolsDirectory "prompts"
        New-Item -ItemType Directory -Force -Path $ScriptsDirectory, $PatchesDirectory, $PromptsDirectory | Out-Null

        $RawBase = $env:CLAUDE_REVIEWLESS_RAW_BASE
        if ([string]::IsNullOrWhiteSpace($RawBase)) {
            $Head = Invoke-RestMethod -UseBasicParsing `
                -Headers @{ Accept = "application/vnd.github+json" } `
                -Uri "https://api.github.com/repos/V4nity-dydx/claude-reviewless/commits/main"
            if ($Head.sha -notmatch '^[0-9a-f]{40}$') {
                throw "could not resolve the current claude-reviewless commit"
            }
            $RawBase = "https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/$($Head.sha)"
        }
        $BuildScript = Join-Path $ScriptsDirectory "build.ps1"
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/build.ps1" -OutFile $BuildScript
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/patches/patch-native-binary.mjs" -OutFile (Join-Path $PatchesDirectory "patch-native-binary.mjs")
        foreach ($Name in @("crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd")) {
            Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/$Name" -OutFile (Join-Path $ScriptsDirectory $Name)
        }
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/install-fluent-korean.mjs" -OutFile (Join-Path $ScriptsDirectory "install-fluent-korean.mjs")
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/prompts/default-system.md" -OutFile (Join-Path $PromptsDirectory "default-system.md")
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/prompts/agent-policy.md" -OutFile (Join-Path $PromptsDirectory "agent-policy.md")
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/prompts/recommended-memory.md" -OutFile (Join-Path $PromptsDirectory "recommended-memory.md")
        $VendorDirectory = Join-Path $ToolsDirectory "vendor\fluent-korean"
        New-Item -ItemType Directory -Force -Path $VendorDirectory | Out-Null
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/vendor/fluent-korean/fluent-korean.md" -OutFile (Join-Path $VendorDirectory "fluent-korean.md")
        Unblock-File -LiteralPath $BuildScript -ErrorAction SilentlyContinue
        $RepoRoot = $ToolsDirectory
    }

    $TemporaryBinary = Join-Path ([IO.Path]::GetTempPath()) ("crack-bin-" + [Guid]::NewGuid().ToString("N") + ".exe")
    try {
        & $BuildScript -SourceBinary $SourceBinary -Output $TemporaryBinary
        if (-not (Test-Path -LiteralPath $TemporaryBinary -PathType Leaf)) {
            throw "build completed without producing $TemporaryBinary"
        }

        New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
        Copy-Item -LiteralPath $TemporaryBinary -Destination $InstalledBinary -Force
        foreach ($Name in @("crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd")) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\$Name") -Destination (Join-Path $InstallDirectory $Name) -Force
        }

        $PromptDirectory = Join-Path $env:APPDATA "crack"
        $PromptPath = Join-Path $PromptDirectory "system.md"
        $AgentPromptPath = Join-Path $PromptDirectory "agent-policy.md"
        New-Item -ItemType Directory -Force -Path $PromptDirectory | Out-Null
        Copy-Item -LiteralPath (Join-Path $RepoRoot "prompts\default-system.md") -Destination $PromptPath -Force
        Copy-Item -LiteralPath (Join-Path $RepoRoot "prompts\agent-policy.md") -Destination $AgentPromptPath -Force

        $ClaudeConfigDirectory = $env:CLAUDE_CONFIG_DIR
        if ([string]::IsNullOrWhiteSpace($ClaudeConfigDirectory)) {
            $ClaudeConfigDirectory = Join-Path $env:USERPROFILE ".claude"
        }
        $Node = (Get-Command node.exe -ErrorAction Stop).Source
        & $Node (Join-Path $RepoRoot "scripts\install-fluent-korean.mjs") `
            $ClaudeConfigDirectory (Join-Path $RepoRoot "vendor\fluent-korean\fluent-korean.md")
        if ($LASTEXITCODE -ne 0) {
            throw "fluent-korean installation failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Remove-Item -LiteralPath $TemporaryBinary -Force -ErrorAction SilentlyContinue
    }

    if ($env:CLAUDE_REVIEWLESS_SKIP_PATH_UPDATE -ne "1") {
        $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
        $PathEntries = @()
        if (-not [string]::IsNullOrWhiteSpace($UserPath)) {
            $PathEntries = @($UserPath -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        }
        $AlreadyPresent = $false
        foreach ($Entry in $PathEntries) {
            if ($Entry.TrimEnd("\") -ieq $InstallDirectory.TrimEnd("\")) {
                $AlreadyPresent = $true
            }
        }
        if (-not $AlreadyPresent) {
            $NewUserPath = (@($PathEntries) + $InstallDirectory) -join ";"
            [Environment]::SetEnvironmentVariable("Path", $NewUserPath, "User")
        }
        if (-not (($env:Path -split ";") | Where-Object { $_.TrimEnd("\") -ieq $InstallDirectory.TrimEnd("\") })) {
            $env:Path = "$InstallDirectory;$env:Path"
        }
    }

    Write-Host "installed: $InstalledBinary"
    & (Join-Path $InstallDirectory "crack.cmd") --version
    Write-Host "system prompt: $PromptPath"
    Write-Host "cross-agent policy: $AgentPromptPath"
    Write-Host "Korean output style: $ClaudeConfigDirectory\output-styles\fluent-korean.md"
    Write-Host "Run: crack"
    Write-Host "Edit the built-in system block: crack-system"
    Write-Warning "The patched executable is a local, intentionally unsigned build. Windows may show an unrecognized-app warning."

    $MemoryChoice = $env:CLAUDE_REVIEWLESS_INSTALL_MEMORY
    $MemorySkipNote = ""
    if ([string]::IsNullOrWhiteSpace($MemoryChoice)) {
        if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
            $MemoryChoice = Read-Host "추천하는 사이버보안 메모리를 등록하시겠어요? [Y/n]"
        }
        else {
            $MemoryChoice = "n"
            $MemorySkipNote = " (no interactive terminal; set CLAUDE_REVIEWLESS_INSTALL_MEMORY=1 to install)"
        }
    }

    if ([string]::IsNullOrWhiteSpace($MemoryChoice) -or $MemoryChoice -match '^(1|y|yes|true)$') {
        $MemoryRulesDirectory = Join-Path $ClaudeConfigDirectory "rules"
        $MemoryPath = Join-Path $MemoryRulesDirectory "reviewless-cybersecurity-context.md"
        New-Item -ItemType Directory -Force -Path $MemoryRulesDirectory | Out-Null
        Copy-Item -LiteralPath (Join-Path $RepoRoot "prompts\recommended-memory.md") -Destination $MemoryPath -Force
        Write-Host "recommended memory installed: $MemoryPath"
    }
    elseif ($MemoryChoice -match '^(0|n|no|false)$') {
        Write-Host "recommended memory: skipped$MemorySkipNote"
    }
    else {
        Write-Warning "recommended memory: skipped (unrecognized answer: $MemoryChoice)"
    }
}
finally {
    if ($ToolsDirectory) {
        Remove-Item -LiteralPath $ToolsDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}
