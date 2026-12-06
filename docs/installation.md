# Installation

SpartanAtlas is a folder of scripts, not a package. You download the repository, fetch its diagram renderer once, and run the commands from that folder. There is nothing to compile and no `npm install`: it has no npm dependencies.

## What you need

| | Needed for | Not needed for |
|---|---|---|
| **Node.js 20 or later** (24 LTS recommended) | Every command | |
| **Git** | Downloading SpartanAtlas, and `npm run setup`, which fetches the pinned diagram renderer (Archify 3.3.4) once | Anything after setup |
| **PowerShell 7** (7.6 LTS is the tested release; 7.4 is the minimum the scripts accept; Windows PowerShell 5.1 is not enough) with **Az.Accounts** 5.0.0 or later and **Az.ResourceGraph** 1.0.0 or later | Azure discovery only: `npm run signin`, `npm run discover`, and the discovery tests (`npm run test:pwsh`, which also need Pester 5.5 or later) | Rendering, reports, exports and every other command. The samples work without it |
| **Chrome, Edge, Chromium or Brave** (optional) | PDF reports and documents, and PNG pictures (`export --format png` or `all`) | HTML, Word, Markdown, Excel, CSV, draw.io, Visio, SVG and JSON output. Without a browser the HTML is still written |
| **Microsoft's Azure icon package** (optional) | Official icons on diagrams and pictures. You download it yourself and accept Microsoft's terms ([Icons](icons.md)) | Everything else: without it a resource shows a generic symbol and its readable type |
| **Docker** (optional) | Running the command line in a container ([Automation](automation.md#docker)) | |

LibreOffice, Microsoft Office, Visio and draw.io are not needed to write the Word, Excel, Visio and draw.io files; SpartanAtlas writes them itself. You need one of those programs only to open the files.

The two Az modules are installed for your account the first time you run `npm run signin` or `npm run discover`, after asking ([what that install does](azure-discovery.md#prerequisites)).

## Install with the script

One line installs SpartanAtlas in a `SpartanAtlas` folder in your home folder. It checks for Git and Node.js 20+ and asks before installing either, runs `npm run setup`, and downloads the Azure icons (which accepts [Microsoft's icon terms](https://learn.microsoft.com/azure/architecture/icons/)). It never signs in to Azure. Read [install.sh](../install.sh) or [install.ps1](../install.ps1) first if you prefer. `SPARTANATLAS_YES=1` answers yes to every question.

```bash
# Linux and macOS
curl -fsSL https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/CloudSpartanLabs/SpartanAtlas/main/install.ps1 | iex
```

## Install by hand

| | Linux | macOS | Windows |
|---|---|---|---|
| Node.js | Your distribution's `nodejs` package, [nodejs.org](https://nodejs.org/) or [nvm](https://github.com/nvm-sh/nvm) | `brew install node` | `winget install --id OpenJS.NodeJS.LTS --source winget` |
| Git | `sudo apt install git` (or `dnf`, `pacman`) | `xcode-select --install` or `brew install git` | `winget install --id Git.Git --source winget` |
| PowerShell 7 (discovery only) | [Microsoft's package for your distribution](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux), or `sudo snap install powershell --classic` | `brew install --cask powershell` | `winget install --id Microsoft.PowerShell --source winget` |
| A browser (PDF and PNG only) | Google Chrome from Google's package, or `chromium` | Any of the four in `/Applications` | Edge is built in |

Open a new terminal after installing, so the new commands are on `PATH`. Then:

```bash
git clone https://github.com/CloudSpartanLabs/SpartanAtlas.git
cd SpartanAtlas
npm run setup                                           # once: fetches the pinned renderer into vendor/archify and checks its commit
npm run icons:azure -- --accept-microsoft-icon-terms    # optional: Microsoft's Azure icons
npm run doctor                                          # what is ready and what is missing
```

On Windows PowerShell, type `npm.cmd` for `npm` when the execution policy blocks `npm` ([Platforms](platforms.md#windows-running-scripts-is-disabled-on-this-system)).

`npm run doctor` prints one line per item. On a computer with everything installed:

```text
ok   Node.js 26.14.0 (20 or later required)
ok   Archify at vendor/archify/archify/bin/archify.mjs (pinned v3.3.4)
ok   Azure icons V25, sha256 f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339
ok   PowerShell 7.6.10 for discovery (use the latest 7.6 LTS patch)
ok   Az.Accounts 5.5.5 (tested 5.5.5)
ok   Az.ResourceGraph 1.3.0 (tested 1.3.0)
ok   Azure sign-in saved for discovery
```

The PowerShell, Az and sign-in lines are information or warnings, never failures: discovery is optional. `doctor` reads only your computer and never prints the account, tenant or subscription.

Then try the [samples](samples.md), or [map your own Azure](user-guide.md#discover-azure).

## Docker

Instead of installing Node.js you can build an image of the command line. It cannot run discovery (no PowerShell) and cannot print PDF or PNG (no browser) unless you build the optional `discovery` target or print outside the container.

```bash
docker build -t spartanatlas .
docker run --rm spartanatlas          # prints the help
```

Mounting inventories and output, the local API in a container, the `discovery` target and what was checked are in [Automation](automation.md#docker).

## Update

- **With the script:** run the install line again and answer N to "Replace it with a fresh copy?". It updates the folder in place and keeps `inventories/` and `out/`. Local changes to tracked files are discarded (`git reset --hard origin/main`).
- **By hand:** in the folder, `git pull`, then `npm run setup`. Setup checks that `vendor/archify` is at the pinned commit; if a new SpartanAtlas pins another Archify release it stops and tells you to delete `vendor/archify` and run it again.
- **Az modules:** Microsoft supports only the newest Az release. `Update-PSResource Az.Accounts, Az.ResourceGraph` in `pwsh`.
- Inventories, snapshot stores and configuration files written by an earlier version keep working: the formats are versioned (`…/v1`).

## Remove

SpartanAtlas writes nothing outside its own folder, except what you asked for by path. To remove it:

1. Delete the `SpartanAtlas` folder. That removes the program, `vendor/` (renderer and icons), `inventories/`, `out/` and a `snapshots/` folder if you kept the default. Copy what you want to keep first.
2. Delete any snapshot store, output folder or log file you placed elsewhere (`--store`, `--out`, `--log-file`, or paths in `spartanatlas.config.json`).
3. Remove a schedule you installed yourself, the same way you added it: `crontab -e`, `systemctl --user disable --now <name>.timer`, or `schtasks /Delete /TN "SpartanAtlas\<profile>"`.
4. Optional, in `pwsh`: `Disconnect-AzAccount` removes the saved Azure session, and `Uninstall-PSResource Az.Accounts, Az.ResourceGraph` removes the modules if nothing else uses them.
5. Optional: `docker rmi spartanatlas` removes an image you built.

Layouts you dragged in an atlas diagram are kept in that browser's local storage for the page's file address; clearing site data for local files removes them.

## What is tested on each system

| | Linux | macOS | Windows |
|---|---|---|---|
| Node tests, demo render and PDF reports, discovery tests with Azure mocked | In CI for the 1.0 line ([Platforms](platforms.md#ci)); the unreleased 1.1.0 line was developed and tested on Linux x86-64 | In CI for the 1.0 line. **The 1.1.0 additions have not been run on macOS** | In CI for the 1.0 line. **The 1.1.0 additions have not been run on Windows** |
| Live sign-in and discovery | Never in CI: it needs a real account. One whole-subscription run of the 1.0 options is recorded in [Azure discovery](azure-discovery.md#results), without its operating system. Options added since are tested with mocks only | Not recorded | Not recorded |
| File access limited to you (0700 and 0600) for snapshot stores, run folders and logs | Yes | Same code path, not checked | Not applicable: files inherit the folder's access |
| The printed Task Scheduler entry (`schedule print`) | Printed and read, never installed | | Not installed or run |
| Docker | Built and run on Linux x86-64 with Docker Desktop | Not checked | Not checked |
| ARM computers | Not checked; the `discovery` Docker target is x86-64 only | Not checked | Not checked |

"The 1.0 line" means what CI ran for the published 1.0 releases. CI does not run on the local development branch, so nothing added since has been through the macOS and Windows runners yet.
