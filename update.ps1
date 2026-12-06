# Update the sermon-gate folder with everything it needs.
#
# Run this from PowerShell, from EITHER folder:
#
#     cd "...\Minimax\sermons-gate"
#     .\update.ps1
#
# or
#
#     cd "...\Minimax\sermons-gate\sermon-gate"
#     .\update.ps1
#
# It works out which folder is the project (the one with the live
# wrangler.toml) and which holds the new files, copies the new files into
# the project, fixes the wrangler.toml, and deploys.
#
# Safe to run more than once.

$ErrorActionPreference = "Stop"

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host ""
Write-Host "  Updating the sermon-gate folder" -ForegroundColor Cyan
Write-Host "  -------------------------------"
Write-Host ""

$Files = @(
    "finish.mjs", "members.mjs", "check-archive.mjs", "find-project.mjs",
    "repair-config.mjs", "setup-domain.mjs", "setup.mjs", "attach-domain.mjs",
    "check-domain.mjs", "get-kv-id.mjs", "README.md",
    "wrangler.toml", "package.json", ".gitignore",
    "src\index.js",
    "test\run.mjs", "test\serve.mjs", "test\browser.py",
    "test\browser_shared.py", "test\browser_playback.py", "test\live-browser.mjs",
    "test\feed.xml"
)

# ---------------------------------------------------------------------------
# 1. Find the folders.
#
# There are at most two that matter:
#   - the PROJECT: where the live wrangler.toml lives
#   - the SOURCE: where the new files live
#
# They may be in either order, either may be nested in the other, and this
# script may be sitting in either one. So look around and work it out.
#
# The SOURCE is found by a marker file that only the new package has. The
# marker is never copied into the project, so running this script again
# always finds the same source folder - it can never mistake the project
# for the source and re-deploy yesterday's code.
# ---------------------------------------------------------------------------

$Marker = ".update-source-marker"

function Get-GateFolders {
    $parent = Split-Path -Parent $Here
    $all = @()

    # This folder, its parent, and their gate-named subfolders.
    foreach ($base in @($Here, $parent)) {
        if (-not $base) { continue }
        $all += $base
        foreach ($d in (Get-ChildItem -Path $base -Directory -ErrorAction SilentlyContinue)) {
            if ($d.Name -match "^sermons?-gate(-update)?$") { $all += $d.FullName }
        }
    }
    return ($all | Select-Object -Unique)
}

function Get-NormalisedPath([string]$p) {
    if (-not $p) { return "" }
    return $p.TrimEnd('\', '/').ToLower()
}

$folders = Get-GateFolders

# ---------------------------------------------------------------------------
# 1b. Work out which folder is the SOURCE and which is the PROJECT.
#
# The SOURCE is the folder holding the marker file. The PROJECT is the
# folder your Worker actually lives in - the one with the live
# wrangler.toml.
#
# The marker file is the anchor, because it is the one thing that is
# NEVER copied into the project. So:
#
#   - if the marker folder is NESTED inside another gate folder, that
#     outer folder is the project (the usual "unzipped into the project"
#     case);
#   - if the marker folder IS the folder you are standing in and it has
#     the toml, it is both the source and the project.
#
# The marker is preferred over the toml because BOTH the package and the
# project ship a wrangler.toml, but only the package ships the marker.
# ---------------------------------------------------------------------------

$withToml = @()
foreach ($f in $folders) {
    if (Test-Path (Join-Path $f "wrangler.toml")) { $withToml += $f }
}

# --- the SOURCE: a folder carrying the marker -----------------------------
$markerFolders = @()
foreach ($f in $folders) {
    if (Test-Path (Join-Path $f $Marker)) { $markerFolders += $f }
}

$source = $null
if ($markerFolders.Count -gt 0) {
    # If one marker folder is inside another, take the INNER one as the
    # source (the package) and the outer one as the project.
    $inner = $null
    foreach ($m in $markerFolders) {
        $mKey = Get-NormalisedPath $m
        foreach ($o in $markerFolders) {
            if ($o -eq $m) { continue }
            $oKey = Get-NormalisedPath $o
            if ($mKey.StartsWith($oKey + "/") -or $mKey.StartsWith($oKey + "\")) {
                $inner = $m
                break
            }
        }
        if ($inner) { break }
    }
    if ($inner) { $source = $inner } else { $source = $markerFolders[0] }
}

# Fallback for an older package with no marker: the folder that has the
# most of the files this script installs.
if (-not $source) {
    $best = $null
    $bestScore = -1
    foreach ($f in $folders) {
        $score = 0
        foreach ($n in @("finish.mjs", "members.mjs", "repair-config.mjs", "src\index.js", "test\run.mjs")) {
            if (Test-Path (Join-Path $f $n)) { $score++ }
        }
        if ($score -gt $bestScore) { $bestScore = $score; $best = $f }
    }
    if ($bestScore -ge 4) { $source = $best }
}

# --- the PROJECT ----------------------------------------------------------
$sourceKey = Get-NormalisedPath $source
$project = $null

# 1. The folder ABOVE the source - the usual layout.
if ($source) {
    $up = Split-Path -Parent ($source.TrimEnd('\', '/'))
    if ($up -and (Test-Path (Join-Path $up "wrangler.toml"))) { $project = $up }
}

# 2. Any other gate folder with a toml that is not the source.
if (-not $project) {
    foreach ($f in $withToml) {
        if ((Get-NormalisedPath $f) -eq $sourceKey) { continue }
        $project = $f
        break
    }
}

# 3. The source itself (the package was unzipped flat into the project).
if (-not $project) { $project = $source }
if (-not $project) { $project = $Here }

if (-not $source) {
    Write-Host "  Could not find the new files." -ForegroundColor Red
    Write-Host ""
    Write-Host "  I looked in and around:" -ForegroundColor Red
    foreach ($f in $folders) { Write-Host "    $f" -ForegroundColor DarkGray }
    Write-Host ""
    Write-Host "  A folder counts only if it has the marker file" -ForegroundColor Yellow
    Write-Host "  (.update-source-marker) or most of the new scripts." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  Unzip the new package so that folder exists, then run this again." -ForegroundColor Yellow
    Write-Host ""
    exit 1
}

Write-Host "  Project folder: $project"
Write-Host "  New files in:   $source"
Write-Host ""
Write-Host "  Installing:"
foreach ($f in $Files) {
    if (Test-Path (Join-Path $source $f)) {
        Write-Host "    + $f" -ForegroundColor DarkGray
    }
}
Write-Host ""

# ---------------------------------------------------------------------------
# 2. Back up the project's current files
# ---------------------------------------------------------------------------
$Backup = Join-Path $project ("backup-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
Write-Host "  Backing up the current files to:"
Write-Host "    $Backup"
Write-Host ""
New-Item -ItemType Directory -Path $Backup -Force | Out-Null

foreach ($f in $Files) {
    $dst = Join-Path $project $f
    if (Test-Path $dst) {
        $b = Join-Path $Backup $f
        New-Item -ItemType Directory -Path (Split-Path -Parent $b) -Force | Out-Null
        Copy-Item $dst $b -Force
    }
}

# ---------------------------------------------------------------------------
# 3. Copy the new files into the project
# ---------------------------------------------------------------------------
$copied = 0
foreach ($f in $Files) {
    $src = Join-Path $source $f
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $project $f
    New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
    Copy-Item $src $dst -Force
    $copied++
}
Write-Host "  [OK] Copied $copied files into $project" -ForegroundColor Green

# ---------------------------------------------------------------------------
# 4. Fix the wrangler.toml
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "  Fixing the wrangler.toml..." -ForegroundColor Cyan
Push-Location $project
try {
    node repair-config.mjs
} finally {
    Pop-Location
}

# ---------------------------------------------------------------------------
# 5. Deploy
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "  Deploying..." -ForegroundColor Cyan
Push-Location $project
try {
    node finish.mjs
} finally {
    Pop-Location
}

Write-Host ""
Write-Host "  Done." -ForegroundColor Green
Write-Host ""
Write-Host "  Your old files are in: $Backup" -ForegroundColor DarkGray
Write-Host ""
