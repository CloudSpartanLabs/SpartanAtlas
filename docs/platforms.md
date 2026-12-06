# Linux, macOS and Windows

SpartanAtlas runs on Linux, macOS and Windows with the same commands. CI runs every check on all three (see [CI](#ci)).

## What you need

The quick-start scripts check for Git and Node.js 20+ and offer to install them, then download SpartanAtlas, its renderer and the official Azure icons, and print the commands to start with: `install.ps1` with winget on Windows, `install.sh` with Homebrew on macOS and your package manager or nvm on Linux (see the [README](../README.md#quick-start)). Set `SPARTANATLAS_YES=1` to answer yes to every question, for example in automation. To install by hand:

| | Needed for | Linux | macOS | Windows |
|---|---|---|---|---|
| Node.js 20 or later (24 LTS recommended) | Everything | Your distribution's `nodejs` package, or [nodejs.org](https://nodejs.org/) | `brew install node` | `winget install --id OpenJS.NodeJS.LTS --source winget` |
| Git | `npm run setup` (fetches Archify once) | `sudo apt install git` (or `dnf`, `pacman`) | `xcode-select --install` or `brew install git` | `winget install --id Git.Git --source winget` |
| Chrome, Edge, Chromium or Brave | PDF reports and documents, and PNG pictures (`export --format png`) | `google-chrome` (Google's package) or `chromium` | Any of them in `/Applications` or `~/Applications` | Edge is built in |
| PowerShell 7.6 | `npm run signin`, `npm run discover`, `npm run test:pwsh`, discovery lines in `npm run doctor` | [Microsoft's package for your distribution](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux), or `sudo snap install powershell --classic` | `brew install --cask powershell`, or the `.pkg` from the [PowerShell releases](https://github.com/PowerShell/PowerShell/releases) | `winget install --id Microsoft.PowerShell --source winget` |
| Az.Accounts and Az.ResourceGraph | Discovery | Installed for you: `npm run signin` and `npm run discover` offer to install them for your account if they are missing. By hand: `Install-PSResource Az.Accounts, Az.ResourceGraph -Scope CurrentUser` in `pwsh` | same | same |

Open a new terminal after installing, so the new commands are on `PATH`. On Windows, *Windows PowerShell 5.1* (`powershell.exe`) is not enough: SpartanAtlas needs PowerShell 7 (`pwsh.exe`). The versions tested are in [Azure discovery](azure-discovery.md#prerequisites).

Then, from the repository folder:

```bash
npm run setup     # once: fetches the pinned Archify renderer
npm test
npm run demo      # diagrams and details pages in out/demo/
npm run doctor    # checks Node, Archify, icons, PowerShell, Az modules and sign-in
```

The same commands work in bash, zsh, PowerShell and the Windows command prompt.

## Windows: "running scripts is disabled on this system"

Windows PowerShell's default execution policy (`Restricted`) blocks `npm.ps1`, the script that runs when you type `npm` in PowerShell. You see:

```text
npm : File C:\Program Files\nodejs\npm.ps1 cannot be loaded because running scripts is disabled on this system.
```

Use either of these:

- Type `npm.cmd` instead of `npm`, for example `npm.cmd run setup` and `npm.cmd run demo`. It needs no policy change and works in Windows PowerShell, PowerShell 7 and the command prompt.
- Or allow local scripts for your account only, once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. Scripts downloaded from the internet still need a signature.

SpartanAtlas's own discovery scripts run in PowerShell 7 (`pwsh`), whose default policy on Windows already allows them.

## Passing options through npm

Options after `--` go to the script: `npm run discover -- -Full`, `npm run discover -- -ResourceGroupId /subscriptions/{subscriptionId}/resourceGroups/rg-production-westus`, `npm run demo -- -Full`. This works in bash, zsh, cmd.exe and PowerShell 7 with npm 10 or later, whose PowerShell launcher keeps the `--`. Without the `--`, npm keeps `-Full` for itself and the script never sees it. If an option seems to be ignored in PowerShell, run `npm.cmd` instead of `npm`, or run the script directly:

```powershell
pwsh -NoProfile -File discovery/azure/Invoke-SpartanAtlasAzureDiscovery.ps1 -Full
```

## PowerShell location

`npm run signin`, `npm run discover`, `npm run test:pwsh` and `npm run doctor` start `pwsh` from `PATH`. If it is installed elsewhere, set `SPARTANATLAS_PWSH` to its full path:

| | Example |
|---|---|
| bash, zsh | `export SPARTANATLAS_PWSH=/opt/microsoft/powershell/7/pwsh` |
| PowerShell | `$env:SPARTANATLAS_PWSH = 'C:\Program Files\PowerShell\7\pwsh.exe'` |
| cmd.exe | `set SPARTANATLAS_PWSH=C:\Program Files\PowerShell\7\pwsh.exe` (no quotes) |

If `pwsh` cannot be started, the command stops with exit code 127 and prints the install command for your OS.

## Sign-in

`npm run signin` signs in through Microsoft's own sign-in screen, so your password and multifactor prompts never pass through SpartanAtlas.

| | What you see |
|---|---|
| Windows | The Windows sign-in window (the Web Account Manager broker, Microsoft's default for Az PowerShell on Windows). It can open behind the terminal: check the taskbar. The broker also satisfies Conditional Access policies that require a registered or compliant device. |
| macOS | A browser tab opens with your username filled in. |
| Linux desktop | A browser tab opens with your username filled in. |
| Linux without a display, or any SSH session | A code to enter at https://microsoft.com/devicelogin from any device. |

Add `-- -UseDeviceAuthentication` to use a code on any OS. On Linux and macOS, SpartanAtlas turns the broker off for its own process (`Update-AzConfig -EnableLoginByWam $false -Scope Process`), because Az.Accounts does not ship the broker's native library for them and sign-in would fail with "Unable to load shared library 'msalruntime'". Discovery makes the same choice, so it reuses the saved sign-in. Your saved Az settings do not change.

## PDF reports

`spartanatlas report` and `npm run demo -- -Full` print with the first browser found:

| | Looked for, in order |
|---|---|
| Windows | Edge, Chrome, Chromium and Brave under `Program Files (x86)`, `Program Files` and `%LOCALAPPDATA%`, then `msedge` and `chrome` on `PATH` |
| macOS | Chrome, Edge, Chromium and Brave in `/Applications`, then `~/Applications` |
| Linux | `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser`, `microsoft-edge`, `brave-browser` on `PATH`, then `/opt/google/chrome/chrome`, then the snap packages in `/snap/bin` |

Set `SPARTANATLAS_BROWSER` to a browser's name or full path to choose one. The browser runs headless with a new, empty profile in the system temporary folder, which is deleted afterwards. So printing works while your browser is open, and it never reads or changes your own profile. A print that takes longer than three minutes is stopped.

Snap browsers (Ubuntu's `chromium` package) can only read and write files in your home folder. If the repository or the output is elsewhere, for example on another disk under `/media` or `/run/media`, install Google Chrome from Google's package or set `SPARTANATLAS_BROWSER` to a non-snap browser.

## Known differences

- **Paths.** Commands print paths with `/` on every OS. Windows accepts them, so you can paste them back into any command.
- **Inventory file names.** Discovery names inventories `inventories/<subscription>-<yyyyMMdd-HHmm>.json`, with the name reduced to lowercase ASCII letters, digits and hyphens. The name is valid on every OS, even when a subscription name contains `: ? * < > | " \ /` or accented letters.
- **Line endings.** Git for Windows converts text files to CRLF by default. SpartanAtlas reads CRLF inventories and fixtures correctly. `npm run setup` fetches Archify with conversion turned off, so the renderer stays exactly as released; it stops and asks you to delete `vendor/archify` if an older checkout was converted.
- **Long paths.** Windows limits most paths to 260 characters. Keep the repository in a short folder such as `C:\src\SpartanAtlas`.

## CI

`.github/workflows/ci.yml` runs when a pull request is opened, reopened, marked ready for review or pushed to (the jobs are skipped while it is a draft), when a release is published, and when started by hand. It does not run on a push to a branch without a pull request, so the unreleased 1.1.0 work, which is local, has not been through these jobs:

| Job | Runs on | Checks |
|---|---|---|
| Node | Ubuntu, macOS and Windows on Node 24; Ubuntu on Node 20 and 26 | `npm run setup`, `npm test`, `npm run demo`, `npm run demo -- -Full` (PDF reports with the runner's Chrome or Edge); on Windows, `npm run demo -- -Full` again from PowerShell |
| Discovery | Ubuntu, macOS and Windows | `npm run test:pwsh` with Pester 6.2.0, Az.Accounts 5.5.5 and Az.ResourceGraph 1.3.0 |

Each Node job uploads `out/demo` as an artifact (`demo-<OS>-node<version>`), so you can download and open the diagrams and PDFs each OS produced. Live sign-in and discovery need a real Azure account and are not run in CI.
