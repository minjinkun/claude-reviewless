param(
    [string]$SourceBinary = $env:CLAUDE_REVIEWLESS_SOURCE,
    [string]$InstallDirectory = $env:CLAUDE_REVIEWLESS_INSTALL_DIR,
    [string]$TargetVersion = $env:CLAUDE_REVIEWLESS_TARGET_VERSION,
    [switch]$RuntimeOnly
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

if ([string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $InstallDirectory = Join-Path $env:LOCALAPPDATA "Programs\crack"
}
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$ToolsDirectory = $null
if ($env:CLAUDE_REVIEWLESS_RUNTIME_ONLY -eq "1") {
    $RuntimeOnly = $true
}
$GeneralInstallDirectory = Join-Path $InstallDirectory "general"
if ((Test-Path -LiteralPath $GeneralInstallDirectory) -and -not (Test-Path -LiteralPath $GeneralInstallDirectory -PathType Container)) {
    throw "refusing to replace non-directory general runtime: $GeneralInstallDirectory"
}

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
    $CandidateWork = Join-Path $CandidateRoot "scripts\crack-work.mjs"
    $CandidateWorkCommand = Join-Path $CandidateRoot "scripts\crack-work.cmd"
    $CandidateBenchmark = Join-Path $CandidateRoot "scripts\crack-work-benchmark.mjs"
    $CandidateBenchmarkCommand = Join-Path $CandidateRoot "scripts\crack-work-benchmark.cmd"
    $CandidateAdaptive = Join-Path $CandidateRoot "scripts\crack-adaptive.mjs"
    $CandidateAdaptiveCommand = Join-Path $CandidateRoot "scripts\crack-adaptive.cmd"
    $CandidateAuto = Join-Path $CandidateRoot "scripts\crack-auto.mjs"
    $CandidateAutoCommand = Join-Path $CandidateRoot "scripts\crack-auto.cmd"
    $CandidateGeneral = Join-Path $CandidateRoot "scripts\crack-general.mjs"
    $CandidateGeneralCommand = Join-Path $CandidateRoot "scripts\crack-general.cmd"
    $CandidateGeneralRuntime = Join-Path $CandidateRoot "scripts\general"
    $CandidateSemanticWorker = Join-Path $CandidateRoot "scripts\semantic-shard-worker.mjs"
    $CandidateSemanticMaterializer = Join-Path $CandidateRoot "scripts\semantic-materializer.mjs"
    if ((Test-Path -LiteralPath $CandidateBuild) -and (Test-Path -LiteralPath $CandidatePatch) -and
        (Test-Path -LiteralPath $CandidatePrompt) -and (Test-Path -LiteralPath $CandidateAgentPrompt) -and
        (Test-Path -LiteralPath $CandidateMemory) -and (Test-Path -LiteralPath $CandidateWork) -and
        (Test-Path -LiteralPath $CandidateWorkCommand) -and (Test-Path -LiteralPath $CandidateBenchmark) -and
        (Test-Path -LiteralPath $CandidateBenchmarkCommand) -and (Test-Path -LiteralPath $CandidateAdaptive) -and
        (Test-Path -LiteralPath $CandidateAdaptiveCommand) -and (Test-Path -LiteralPath $CandidateAuto) -and
        (Test-Path -LiteralPath $CandidateAutoCommand) -and (Test-Path -LiteralPath $CandidateGeneral) -and
        (Test-Path -LiteralPath $CandidateGeneralCommand) -and (Test-Path -LiteralPath $CandidateGeneralRuntime -PathType Container) -and
        (Test-Path -LiteralPath $CandidateSemanticWorker) -and
        (Test-Path -LiteralPath $CandidateSemanticMaterializer)) {
        $BuildScript = $CandidateBuild
        $RepoRoot = $CandidateRoot
    }
}

$TargetMode = ""
if ($RepoRoot) {
    $PackagedTargetVersionPath = Join-Path $RepoRoot ".claude-reviewless-target-version"
    $PackagedTargetModePath = Join-Path $RepoRoot ".claude-reviewless-target-mode"
    if (Test-Path -LiteralPath $PackagedTargetVersionPath -PathType Leaf) {
        $PackagedTargetVersion = (Get-Content -LiteralPath $PackagedTargetVersionPath -Raw).Trim()
        $PackagedTargetMode = (Get-Content -LiteralPath $PackagedTargetModePath -Raw).Trim()
        if (-not [string]::IsNullOrWhiteSpace($TargetVersion) -and $TargetVersion -ne $PackagedTargetVersion) {
            throw "this release bundle is locked to Claude Code $PackagedTargetVersion, not $TargetVersion"
        }
        $TargetVersion = $PackagedTargetVersion
        $TargetMode = $PackagedTargetMode
    }
}
if (-not [string]::IsNullOrWhiteSpace($TargetVersion) -and $TargetVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9._-]+)?$') {
    throw "invalid target Claude Code version: $TargetVersion"
}
if ($TargetMode -notin @("", "source-module", "aot-transport")) {
    throw "invalid release bundle mode: $TargetMode"
}
if ($TargetMode -eq "aot-transport") {
    throw "the Claude Code $TargetVersion AOT release bundle currently supports Linux x86-64 only"
}

try {
    if (-not $BuildScript) {
        $ToolsDirectory = Join-Path ([IO.Path]::GetTempPath()) ("crack-tools-" + [Guid]::NewGuid().ToString("N"))
        $ScriptsDirectory = Join-Path $ToolsDirectory "scripts"
        $GeneralDirectory = Join-Path $ScriptsDirectory "general"
        $PatchesDirectory = Join-Path $ToolsDirectory "patches"
        $PromptsDirectory = Join-Path $ToolsDirectory "prompts"
        New-Item -ItemType Directory -Force -Path $ScriptsDirectory, $GeneralDirectory, $PatchesDirectory, $PromptsDirectory | Out-Null

        $RawBase = $env:CLAUDE_REVIEWLESS_RAW_BASE
        if ([string]::IsNullOrWhiteSpace($RawBase)) {
            $Head = Invoke-RestMethod -UseBasicParsing `
                -Headers @{ Accept = "application/vnd.github+json" } `
                -Uri "https://api.github.com/repos/minjinkun/claude-reviewless/commits/main"
            if ($Head.sha -notmatch '^[0-9a-f]{40}$') {
                throw "could not resolve the current claude-reviewless commit"
            }
            $RawBase = "https://raw.githubusercontent.com/minjinkun/claude-reviewless/$($Head.sha)"
        }
        $BuildScript = Join-Path $ScriptsDirectory "build.ps1"
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/build.ps1" -OutFile $BuildScript
        Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/patches/patch-native-binary.mjs" -OutFile (Join-Path $PatchesDirectory "patch-native-binary.mjs")
        foreach ($Name in @("crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd", "crack-work.cmd", "crack-work.mjs", "crack-work-benchmark.cmd", "crack-work-benchmark.mjs", "crack-adaptive.cmd", "crack-adaptive.mjs", "crack-auto.cmd", "crack-auto.mjs", "crack-general.cmd", "crack-general.mjs", "semantic-shard-worker.mjs", "semantic-materializer.mjs")) {
            Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/$Name" -OutFile (Join-Path $ScriptsDirectory $Name)
        }
        foreach ($Name in @("common.mjs", "artifact-store.mjs", "dag-executor.mjs", "decomposition-policy.mjs", "planner.mjs", "task-ir.mjs", "verifier-registry.mjs", "workspace.mjs")) {
            Invoke-WebRequest -UseBasicParsing -Uri "$RawBase/scripts/general/$Name" -OutFile (Join-Path $GeneralDirectory $Name)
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

    if ($RuntimeOnly) {
        New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
        foreach ($Name in @("crack-auto.cmd", "crack-auto.mjs", "crack-general.cmd", "crack-general.mjs", "semantic-shard-worker.mjs", "semantic-materializer.mjs")) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\$Name") -Destination (Join-Path $InstallDirectory $Name) -Force
        }
        $InstalledGeneralDirectory = Join-Path $InstallDirectory "general"
        New-Item -ItemType Directory -Force -Path $InstalledGeneralDirectory | Out-Null
        foreach ($Name in @("common.mjs", "artifact-store.mjs", "dag-executor.mjs", "decomposition-policy.mjs", "planner.mjs", "task-ir.mjs", "verifier-registry.mjs", "workspace.mjs")) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\general\$Name") -Destination (Join-Path $InstalledGeneralDirectory $Name) -Force
        }
        Write-Host "automation runtime installed without rebuilding a Claude binary"
        Write-Host "Run automatic cyber planner: crack-auto"
        Write-Host "Run general semantic planner: crack-general"
        Write-Host "Select an existing patched binary with --crack-version when needed."
        return
    }

    $TemporaryBinary = Join-Path ([IO.Path]::GetTempPath()) ("crack-bin-" + [Guid]::NewGuid().ToString("N") + ".exe")
    try {
        & $BuildScript -SourceBinary $SourceBinary -Output $TemporaryBinary
        if (-not (Test-Path -LiteralPath $TemporaryBinary -PathType Leaf)) {
            throw "build completed without producing $TemporaryBinary"
        }

        $PatchedVersion = ((& $TemporaryBinary --version) | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or $PatchedVersion -notmatch '^([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^\s]+)?)-reviewless \(Claude Code\)$') {
            throw "could not determine the patched Claude Code version: $PatchedVersion"
        }
        $Version = $Matches[1]
        if (-not [string]::IsNullOrWhiteSpace($TargetVersion) -and $Version -ne $TargetVersion) {
            throw "release target mismatch: expected Claude Code $TargetVersion, found $Version"
        }
        if ($TargetMode -and $TargetMode -ne "source-module") {
            throw "release mode mismatch for Claude Code ${Version}: expected $TargetMode, detected source-module"
        }
        $VersionsDirectory = Join-Path $InstallDirectory "versions"
        $VersionDirectory = Join-Path $VersionsDirectory "crack-v$Version"
        $InstalledBinary = Join-Path $VersionDirectory "crack-bin.exe"

        New-Item -ItemType Directory -Force -Path $InstallDirectory, $VersionsDirectory, $VersionDirectory | Out-Null
        Copy-Item -LiteralPath $TemporaryBinary -Destination $InstalledBinary -Force
        [IO.File]::WriteAllText((Join-Path $InstallDirectory "current-version"), "$Version`n")
        foreach ($Name in @("crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd", "crack-work.cmd", "crack-work.mjs", "crack-work-benchmark.cmd", "crack-work-benchmark.mjs", "crack-adaptive.cmd", "crack-adaptive.mjs", "crack-auto.cmd", "crack-auto.mjs", "crack-general.cmd", "crack-general.mjs", "semantic-shard-worker.mjs", "semantic-materializer.mjs")) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\$Name") -Destination (Join-Path $InstallDirectory $Name) -Force
        }
        $InstalledGeneralDirectory = Join-Path $InstallDirectory "general"
        New-Item -ItemType Directory -Force -Path $InstalledGeneralDirectory | Out-Null
        foreach ($Name in @("common.mjs", "artifact-store.mjs", "dag-executor.mjs", "decomposition-policy.mjs", "planner.mjs", "task-ir.mjs", "verifier-registry.mjs", "workspace.mjs")) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts\general\$Name") -Destination (Join-Path $InstalledGeneralDirectory $Name) -Force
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
    & (Join-Path $InstallDirectory "crack.cmd") --crack-version $Version --version
    Write-Host "system prompt: $PromptPath"
    Write-Host "cross-agent policy: $AgentPromptPath"
    Write-Host "Korean output style: $ClaudeConfigDirectory\output-styles\fluent-korean.md"
    Write-Host "Run: crack"
    Write-Host "Run persistent work: crack-work"
    Write-Host "Benchmark strategies: crack-work-benchmark"
    Write-Host "Run adaptive search: crack-adaptive"
    Write-Host "Run automatic cyber planner: crack-auto"
    Write-Host "Run general semantic planner: crack-general"
    Write-Host "Edit the built-in system block: crack-system"
    Write-Warning "The patched executable is a local, intentionally unsigned build. Windows may show an unrecognized-app warning."

    $MemoryChoice = $env:CLAUDE_REVIEWLESS_INSTALL_MEMORY
    $MemorySkipNote = ""
    if ([string]::IsNullOrWhiteSpace($MemoryChoice)) {
        if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
            $MemoryChoice = Read-Host "Install the recommended technical-work memory? [Y/n]"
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
