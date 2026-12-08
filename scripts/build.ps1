param(
    [string]$SourceBinary = $env:CLAUDE_REVIEWLESS_SOURCE,
    [string]$Output = $env:CLAUDE_REVIEWLESS_OUTPUT
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

$RepoRoot = Split-Path -Parent $PSScriptRoot

if ($env:OS -ne "Windows_NT") {
    throw "unsupported platform: this script requires native Windows PowerShell or PowerShell 7 on Windows"
}

$Node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $Node) {
    $Node = Get-Command node -ErrorAction SilentlyContinue
}
if (-not $Node) {
    throw "Node.js 18 or newer is required"
}

$NodeMajor = [int]((& $Node.Source -p "Number(process.versions.node.split('.')[0])").Trim())
if ($NodeMajor -lt 18) {
    throw "Node.js 18 or newer is required; found $(& $Node.Source --version)"
}

if ([string]::IsNullOrWhiteSpace($SourceBinary)) {
    $Claude = Get-Command claude.exe -ErrorAction SilentlyContinue
    if (-not $Claude) {
        $Claude = Get-Command claude -ErrorAction SilentlyContinue
    }
    if (-not $Claude -or $Claude.CommandType -notin @("Application", "ExternalScript")) {
        throw "official Claude Code was not found; pass -SourceBinary or set CLAUDE_REVIEWLESS_SOURCE"
    }
    $SourceBinary = $Claude.Source
}

$SourceBinary = [IO.Path]::GetFullPath($SourceBinary)
if (-not (Test-Path -LiteralPath $SourceBinary -PathType Leaf)) {
    throw "source is not a file: $SourceBinary"
}

$SourceVersion = ((& $SourceBinary --version) | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $SourceVersion -notmatch '^([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^\s]+)?) \(Claude Code\)$') {
    throw "unsupported source version: $SourceVersion`nexpected a native Claude Code release version"
}
$Version = $Matches[1]
Write-Host "source version: $Version"

if ([string]::IsNullOrWhiteSpace($Output)) {
    $Platform = "win32-x64"
    if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") {
        $Platform = "win32-arm64"
    }
    $Output = Join-Path $RepoRoot "dist\crack-v$Version-$Platform.exe"
}
$Output = [IO.Path]::GetFullPath($Output)
if ($Output -eq $SourceBinary) {
    throw "refusing to overwrite the official Claude Code binary"
}

$OutputDirectory = Split-Path -Parent $Output
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

& $Node.Source (Join-Path $RepoRoot "patches\patch-native-binary.mjs") $SourceBinary $Output
if ($LASTEXITCODE -ne 0) {
    throw "native binary patch failed with exit code $LASTEXITCODE"
}

$PatchedVersion = ((& $Output --version) | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $PatchedVersion -ne "$Version-reviewless (Claude Code)") {
    Remove-Item -LiteralPath $Output -Force -ErrorAction SilentlyContinue
    throw "patched binary verification failed: $PatchedVersion"
}

& $Output --help | Out-Null
if ($LASTEXITCODE -ne 0) {
    Remove-Item -LiteralPath $Output -Force -ErrorAction SilentlyContinue
    throw "patched binary help smoke test failed with exit code $LASTEXITCODE"
}

Write-Host "built: $Output"
Write-Host "version: $PatchedVersion"
Write-Warning "This local PE build is intentionally unsigned because patching invalidates Anthropic's Authenticode signature."
