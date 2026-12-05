# SpartanAtlas quick start for Windows (Windows PowerShell 5.1 or PowerShell 7).
#
#   irm https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.ps1 | iex
#
# Checks for Git and Node.js 20 or later and offers to install what is missing
# with winget. Then downloads SpartanAtlas to $HOME\SpartanAtlas, fetches the
# diagram renderer and Microsoft's official Azure icons, and prints how to start.
# It does not render anything itself. Nothing is installed without asking. Read-only toward Azure: this script does
# not sign in or contact Azure.

& {
  $ErrorActionPreference = 'Continue'
  $Repo = 'https://github.com/CloudSpartanLabs/SpartanAtlas.git'
  $Target = Join-Path $HOME 'SpartanAtlas'
  $OnWindows = $env:OS -eq 'Windows_NT'
  $Npm = if ($OnWindows) { 'npm.cmd' } else { 'npm' }

  function Say($text) { Write-Host "SpartanAtlas: $text" -ForegroundColor Cyan }
  function Warn($text) { Write-Host "SpartanAtlas: $text" -ForegroundColor Yellow }
  function Ask($question) {
    if ($env:SPARTANATLAS_YES -eq '1') { return $true }
    $answer = Read-Host "$question [y/N]"
    return $answer -match '^(y|yes)$'
  }
  function Refresh-Path {
    if ($OnWindows) {
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
  }
  function Node-Major {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return 0 }
    $v = (& node -v) -replace '^v', ''
    return [int]($v.Split('.')[0])
  }
  function Install-WithWinget($id, $name) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      Warn "winget is not available. Install $name yourself, then run this again. See https://github.com/CloudSpartanLabs/SpartanAtlas/blob/main/docs/platforms.md"
      return $false
    }
    Say "Installing $name with winget..."
    & winget install --id $id --exact --source winget --accept-package-agreements --accept-source-agreements | Out-Host
    Refresh-Path
    return $true
  }

  # 1. Git
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Warn 'Git is not installed. SpartanAtlas needs it to download itself and its renderer.'
    if (-not ($OnWindows -and (Ask 'Install Git now with winget?') -and (Install-WithWinget 'Git.Git' 'Git'))) { Warn 'Stopped: Git is required.'; return }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Warn 'Git was installed but is not on PATH yet. Open a new PowerShell window and run this again.'; return }
  }

  # 2. Node.js 20 or later
  $major = Node-Major
  if ($major -lt 20) {
    if ($major -eq 0) { Warn 'Node.js is not installed. SpartanAtlas needs Node.js 20 or later.' }
    else { Warn "Node.js $major is installed. SpartanAtlas needs Node.js 20 or later." }
    $verb = if ($major -eq 0) { 'Install' } else { 'Upgrade to' }
    if (-not ($OnWindows -and (Ask "$verb Node.js LTS now with winget?") -and (Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS'))) { Warn 'Stopped: Node.js 20 or later is required. Get it from https://nodejs.org/'; return }
    if ((Node-Major) -lt 20) { Warn 'Node.js was installed but is not on PATH yet. Open a new PowerShell window and run this again.'; return }
  }
  Say "Using Git $((& git --version) -replace 'git version ', '') and Node.js $(& node -v)."

  # 3. Download, or replace or update an existing copy
  if (Test-Path $Target) {
    Warn "$Target already exists."
    if (Ask "Replace it with a fresh copy? Everything in it is deleted, including your inventories\ and out\ folders. Answer N to update it in place and keep them") {
      Set-Location $HOME
      Remove-Item -Recurse -Force $Target
    }
  }
  if (Test-Path $Target) {
    Set-Location $Target
    Say 'Updating the existing copy (your inventories\ and out\ folders are kept)...'
    & git fetch origin main
    if ($LASTEXITCODE -ne 0) { Warn "Stopped: $Target is not a SpartanAtlas download that can be updated. Move it away and run this again."; return }
    & git reset --hard origin/main
  } else {
    & git clone $Repo $Target
    if ($LASTEXITCODE -ne 0) { Warn 'Stopped: the download failed.'; return }
    Set-Location $Target
  }

  # 4. Fetch the renderer and the official Azure icons
  & $Npm run setup
  if ($LASTEXITCODE -ne 0) { Warn 'Stopped: setup failed. The messages above say why.'; return }
  Say "Downloading Microsoft's Azure architecture icons. Microsoft's terms apply: https://learn.microsoft.com/azure/architecture/icons/"
  & $Npm run icons:azure -- --accept-microsoft-icon-terms
  if ($LASTEXITCODE -ne 0) { Warn "The icons were not downloaded; diagrams will show type labels instead. Retry later with: $Npm run icons:azure -- --accept-microsoft-icon-terms" }

  # 5. How to start
  Write-Host ''
  Say "Installed in $Target"
  Write-Host @"

  Try it:
    cd $Target
    $Npm run demo          # render the fictional samples into out\demo\
    start out\demo\index.html
    $Npm run demo:full     # the same, with PDF reports

  Map your own Azure (needs PowerShell 7.6 and the Reader role):
    $Npm run signin        # sign in and choose a subscription
    $Npm run discover:full # read every resource group and write the PDF report

  More: https://github.com/CloudSpartanLabs/SpartanAtlas#quick-start

"@
}
