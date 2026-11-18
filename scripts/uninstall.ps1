param(
    [string]$InstallDirectory = $env:CLAUDE_REVIEWLESS_INSTALL_DIR
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

if ([string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $InstallDirectory = Join-Path $env:LOCALAPPDATA "Programs\crack"
}
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$KnownFiles = @("crack-bin.exe", "crack.ps1", "crack.cmd", "crack-system.ps1", "crack-system.cmd")
foreach ($Name in $KnownFiles) {
    $Target = Join-Path $InstallDirectory $Name
    if (Test-Path -LiteralPath $Target) {
        Remove-Item -LiteralPath $Target -Force
        Write-Host "removed: $Target"
    }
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
