# ---------------------------------------------------------------------------
# update-bible-app-link.ps1
#
# Run this AFTER you change the Cloudflare account subdomain from
# "leyesapps" to "winnersrva" (or whatever you chose).
#
# It rewrites the two Bible-app links on the Cloudflare Pages site so they
# point at the new hostname. The Google Play listing needs NO change: its
# website field points at wordupbibleapp.netlify.app and its privacy policy
# at bibleinafricanlanguages.netlify.app/privacy.html, neither of which is a
# workers.dev address.
#
# Usage (PowerShell, on the machine that has the Pages project checked out):
#
#   .\update-bible-app-link.ps1
#   .\update-bible-app-link.ps1 -NewHost bible-app.winnersrva.workers.dev
#
# If you keep the old hostname (you did not change the account subdomain),
# run nothing at all — the existing links are already correct.
# ---------------------------------------------------------------------------

param(
    [string]$NewHost = "bible-app.winnersrva.workers.dev",
    [string]$RepoPath = "$env:USERPROFILE\OneDrive\Documents\Vibe Coding\Minimax"
)

$ErrorActionPreference = "Stop"

$oldHost = "bible-app.leyesapps.workers.dev"

Write-Host ""
Write-Host "  Bible app link updater"
Write-Host "  old: $oldHost"
Write-Host "  new: $NewHost"
Write-Host ""

# --- 1. Find the site source -----------------------------------------------
$candidates = @(
    (Join-Path $RepoPath "wordupbibleapp"),
    (Join-Path $RepoPath "bible-app"),
    (Join-Path $RepoPath "Bible App"),
    "$env:USERPROFILE\OneDrive\Documents\Vibe Coding"
)

$siteFile = $null
foreach ($c in $candidates) {
    if (-not (Test-Path $c)) { continue }
    $hit = Get-ChildItem -Path $c -Filter "index.html" -Recurse -ErrorAction SilentlyContinue |
           Where-Object { $_.FullName -notmatch "node_modules|\\.git\\|dist\\|build\\" } |
           Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match [regex]::Escape($oldHost) } |
           Select-Object -First 1
    if ($hit) { $siteFile = $hit.FullName; break }
}

if (-not $siteFile) {
    Write-Host "  No file containing $oldHost was found." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  That usually means one of two things:" -ForegroundColor Yellow
    Write-Host "    1. You did not change the account subdomain - in that case"
    Write-Host "       there is nothing to do. You are finished." -ForegroundColor Yellow
    Write-Host "    2. The site source is in a different folder. Point this"
    Write-Host "       script at it with:" -ForegroundColor Yellow
    Write-Host "         .\update-bible-app-link.ps1 -RepoPath 'C:\path\to\folder'" -ForegroundColor Yellow
    Write-Host ""
    exit 0
}

Write-Host "  Found: $siteFile"

# --- 2. Replace ------------------------------------------------------------
$content = Get-Content $siteFile -Raw
$before  = ([regex]::Matches($content, [regex]::Escape($oldHost))).Count
$content = $content.Replace($oldHost, $NewHost)
Set-Content -Path $siteFile -Value $content -NoNewline -Encoding UTF8

$after = ([regex]::Matches((Get-Content $siteFile -Raw), [regex]::Escape($oldHost))).Count
Write-Host "  Replaced $before occurrence(s). $oldHost still present: $after" -ForegroundColor Green

# --- 3. Report what still points at the old hostname -----------------------
Write-Host ""
Write-Host "  Checking the rest of the folder for the old hostname..." -ForegroundColor DarkGray

$leftovers = @()
foreach ($c in $candidates) {
    if (-not (Test-Path $c)) { continue }
    $leftovers += Get-ChildItem -Path $c -Include "*.html","*.js","*.json","*.md","*.css" -Recurse -ErrorAction SilentlyContinue |
                  Where-Object { $_.FullName -notmatch "node_modules|\\.git\\" } |
                  Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match [regex]::Escape($oldHost) } |
                  Select-Object -ExpandProperty FullName
}

if ($leftovers.Count -eq 0) {
    Write-Host "  Clean - no remaining references." -ForegroundColor Green
} else {
    Write-Host "  Still referencing the old hostname (each is a one-line edit):" -ForegroundColor Yellow
    $leftovers | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
}

# --- 4. How to publish -----------------------------------------------------
Write-Host ""
Write-Host "  Next step: publish the change." -ForegroundColor Cyan
Write-Host "    If the site is a Cloudflare Pages project connected to Git:"
Write-Host "      git add . ; git commit -m 'chore: update Bible app worker URL'"
Write-Host "      git push"
Write-Host "    Pages redeploys automatically from the push."
Write-Host ""
Write-Host "    If the site is deployed manually with wrangler:"
Write-Host "      npx wrangler pages deploy <folder> --project-name wordupbibleapp"
Write-Host ""
Write-Host "  Then verify:" -ForegroundColor Cyan
Write-Host "    curl -sI https://wordupbibleapp.pages.dev | Select-String 'HTTP'"
Write-Host "    curl -s https://wordupbibleapp.pages.dev | Select-String 'workers.dev'"
Write-Host ""
