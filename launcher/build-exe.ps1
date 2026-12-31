param(
    [string]$OutputExe = "D:\Job Hunting\JobHunting.exe"
)

$ErrorActionPreference = "Stop"

$scriptDir = $PSScriptRoot
$iconScript = Join-Path $scriptDir "generate-icon.ps1"
$iconPath = Join-Path $scriptDir "job-hunting.ico"
$csPath = Join-Path $scriptDir "JobHuntingLauncher.cs"

$cscPath = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $cscPath)) {
    throw "csc.exe not found at $cscPath"
}

Write-Output "[build:exe] Generating Neo-brutalist icon..."
& $iconScript -OutputPath $iconPath

$outDir = Split-Path -Parent $OutputExe
if ($outDir -and -not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

Write-Output "[build:exe] Compiling $OutputExe..."
& $cscPath `
    /nologo `
    /optimize+ `
    /target:winexe `
    /win32icon:$iconPath `
    /out:$OutputExe `
    /r:System.dll `
    /r:System.Drawing.dll `
    /r:System.Windows.Forms.dll `
    $csPath

if ($LASTEXITCODE -ne 0) {
    throw "csc.exe failed with exit code $LASTEXITCODE"
}

$exeItem = Get-Item $OutputExe
Write-Output "[build:exe] Done: $($exeItem.FullName) ($($exeItem.Length) bytes)"
