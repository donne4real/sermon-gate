# ---------------------------------------------------------------------------
# update-portfolio-links.ps1
#
# Run this AFTER you change the Cloudflare account subdomain, and AFTER you
# have pushed the portfolio update. It rewrites the two Bible-app URLs in
# the portfolio's data file so they point at the new hostname.
#
#   .\update-portfolio-links.ps1
#   .\update-portfolio-links.ps1 -NewHost bible-app.winnersrva.workers.dev
#   .\update-portfolio-links.ps1 -RepoPath 'C:\path\to\portfolio'
#
# The portfolio repo is public: https://github.com/donne4real/portfolio
# Push to main and GitHub Actions redeploys Netlify.
# ---------------------------------------------------------------------------

param(
    [string]$NewHost = "bible-app.winnersrva.workers.dev",
    [string]$RepoPath = ""
)

$ErrorActionPreference = "Stop"
$oldHost = "bible-app.leyesapps.workers.dev"

Write-Host ""
Write-Host "  Portfolio link updater"
Write-Host "  old: $oldHost"
Write-Host "  new: $NewHost"
Write-Host ""

# --- 1. Locate the portfolio repo ------------------------------------------
$found = $null

if ($RepoPath) {
    if (Test-Path $RepoPath) {
        $hit = Get-ChildItem -Path $RepoPath -Filter "projects.js" -Recurse -ErrorAction SilentlyContinue |
               Where-Object { $_.FullName -notmatch "node_modules|\\.git\\" } | Select-Object -First 1
        if ($hit) { $found = $hit.FullName }
    }
} else {
    $searchRoots = @(
        "$env:USERPROFILE\OneDrive\Documents\Vibe Coding\Minimax",
        "$env:USERPROFILE\Downloads",
        "$env:USERPROFILE\Documents",
        "$env:USERPROFILE"
    ) | Where-Object { Test-Path $_ }

    foreach ($root in $searchRoots) {
        $hit = Get-ChildItem -Path $root -Filter "projects.js" -Recurse -Depth 4 -ErrorAction SilentlyContinue |
               Where-Object { $_.FullName -notmatch "node_modules|\\.git\\" } |
               Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match [regex]::Escape($oldHost) } |
               Select-Object -First 1
        if ($hit) { $found = $hit.FullName; break }
    }
}

if (-not $found) {
    Write-Host "  Could not find assets/js/projects.js containing the old hostname." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  If you have not pushed the portfolio update yet, do that first:" -ForegroundColor Yellow
    Write-Host "    cd C:\Users\leyea\Downloads" -ForegroundColor Yellow
    Write-Host "    .\apply-portfolio-update.ps1" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  Otherwise point this script at the repo:" -ForegroundColor Yellow
    Write-Host "    .\update-portfolio-links.ps1 -RepoPath 'C:\path\to\portfolio'" -ForegroundColor Yellow
    Write-Host ""
    exit 0
}

Write-Host "  Found: $found"

# --- 2. Replace ------------------------------------------------------------
$content = Get-Content $found -Raw
$before  = ([regex]::Matches($content, [regex]::Escape($oldHost))).Count
$content = $content.Replace($oldHost, $NewHost)
Set-Content -Path $found -Value $content -NoNewline -Encoding UTF8

$after = ([regex]::Matches((Get-Content $found -Raw), [regex]::Escape($oldHost))).Count
Write-Host "  Replaced $before occurrence(s). Old hostname still present: $after" -ForegroundColor Green

# --- 3. Bump the asset version so browsers pick up the change --------------
$dataFile = Join-Path (Split-Path (Split-Path $found -Parent) -Parent) "index.html"
if (Test-Path $dataFile) {
    $html = Get-Content $dataFile -Raw
    # Preserve the 8-digit date shape so the version stays consistent with
    # the other assets (style.css, main.js, resume.css).
    $stamp = Get-Date -Format "yyyyMMdd"
    $newHtml = [regex]::Replace($html, 'projects\.js\?v=\d+', "projects.js?v=$stamp")
    if ($newHtml -ne $html) {
        Set-Content -Path $dataFile -Value $newHtml -NoNewline -Encoding UTF8
        Write-Host "  Bumped the projects.js version string in index.html" -ForegroundColor Green
    }
}

# --- 4. Publish ------------------------------------------------------------
Write-Host ""
Write-Host "  Next step: publish." -ForegroundColor Cyan
Write-Host "    cd (the portfolio repo folder)"
Write-Host "    git add assets/js/projects.js index.html"
Write-Host "    git commit -m 'chore: update Bible app worker URL'"
Write-Host "    git push main"
Write-Host ""
Write-Host "  GitHub Actions then redeploys Netlify. Verify after ~1 minute:" -ForegroundColor Cyan
Write-Host "    curl -s https://leye-ajibola.netlify.app/assets/js/projects.js | Select-String 'workers.dev'" -ForegroundColor Cyan
Write-Host ""
