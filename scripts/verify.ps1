param(
    [string]$Binary = "crack.cmd"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$Actual = ((& $Binary --version) | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $Actual -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][^\s]+)?-reviewless \(Claude Code\)$') {
    throw "version check failed: got '$Actual'"
}

& $Binary --help | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "help smoke test failed with exit code $LASTEXITCODE"
}

Write-Host "verified: $Actual"
