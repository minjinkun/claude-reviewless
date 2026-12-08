param(
    [string]$InstallDirectory = $env:CLAUDE_REVIEWLESS_INSTALL_DIR
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

if ([string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $InstallDirectory = Join-Path $env:LOCALAPPDATA "Programs\crack"
}
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$KnownFiles = @("crack-bin.exe", "current-version", "crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd", "crack-work.cmd", "crack-work.mjs", "crack-work-benchmark.cmd", "crack-work-benchmark.mjs", "crack-adaptive.cmd", "crack-adaptive.mjs", "crack-auto.cmd", "crack-auto.mjs", "crack-general.cmd", "crack-general.mjs", "semantic-shard-worker.mjs", "semantic-materializer.mjs")
foreach ($Name in $KnownFiles) {
    $Target = Join-Path $InstallDirectory $Name
    if (Test-Path -LiteralPath $Target) {
        Remove-Item -LiteralPath $Target -Force
        Write-Host "removed: $Target"
    }
}

$GeneralDirectory = Join-Path $InstallDirectory "general"
if (Test-Path -LiteralPath $GeneralDirectory -PathType Container) {
    foreach ($Name in @("common.mjs", "artifact-store.mjs", "dag-executor.mjs", "planner.mjs", "task-ir.mjs", "verifier-registry.mjs", "workspace.mjs")) {
        $Target = Join-Path $GeneralDirectory $Name
        if (Test-Path -LiteralPath $Target -PathType Leaf) {
            Remove-Item -LiteralPath $Target -Force
        }
    }
    if (-not (Get-ChildItem -LiteralPath $GeneralDirectory -Force | Select-Object -First 1)) {
        Remove-Item -LiteralPath $GeneralDirectory -Force
    }
}

$VersionsDirectory = Join-Path $InstallDirectory "versions"
if (Test-Path -LiteralPath $VersionsDirectory -PathType Container) {
    Remove-Item -LiteralPath $VersionsDirectory -Recurse -Force
    Write-Host "removed: $VersionsDirectory"
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not [string]::IsNullOrWhiteSpace($UserPath)) {
    $Remaining = @($UserPath -split ";" | Where-Object {
        -not [string]::IsNullOrWhiteSpace($_) -and $_.TrimEnd("\") -ine $InstallDirectory.TrimEnd("\")
    })
    [Environment]::SetEnvironmentVariable("Path", ($Remaining -join ";"), "User")
}

if ((Test-Path -LiteralPath $InstallDirectory -PathType Container) -and
    -not (Get-ChildItem -LiteralPath $InstallDirectory -Force | Select-Object -First 1)) {
    Remove-Item -LiteralPath $InstallDirectory -Force
}

Write-Host "uninstall complete; reopen PowerShell to refresh PATH"
Write-Host "The prompt and cross-agent policy files in $env:APPDATA\crack were preserved."
