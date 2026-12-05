#!/usr/bin/env node
// Runs PowerShell 7 with the given arguments: SPARTANATLAS_PWSH if set, otherwise
// "pwsh" on PATH. Used by "npm run signin", "npm run discover" and
// "npm run test:pwsh". Arguments after "--" (npm run discover -- -Full) arrive here
// unchanged on Linux, macOS and Windows, and are passed on without a shell.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How to install PowerShell 7 on `platform`. */
export function installHint(platform = process.platform) {
  if (platform === 'win32') return 'Install it with: winget install --id Microsoft.PowerShell --source winget\n(Windows PowerShell 5.1, powershell.exe, is not enough: SpartanAtlas needs PowerShell 7, pwsh.exe.)';
  if (platform === 'darwin') return 'Install it with: brew install --cask powershell\n(or the macOS .pkg from https://github.com/PowerShell/PowerShell/releases)';
  return "Install Microsoft's package for your distribution: https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux\n(or: sudo snap install powershell --classic)";
}

/** The message shown when PowerShell cannot be started. */
export function missingPwshMessage(pwsh, platform = process.platform, err = null) {
  const why = err?.code === 'ENOENT' ? 'not found' : err?.code === 'EACCES' ? 'not executable' : (err?.message ?? 'did not start');
  return `SpartanAtlas: could not start PowerShell 7 as "${pwsh}" (${why}).\n`
    + `${installHint(platform)}\n`
    + 'Then open a new terminal so pwsh is on PATH, or set SPARTANATLAS_PWSH to the full path of pwsh. See docs/platforms.md.\n';
}

/** Run pwsh with `args`, inheriting the terminal. Returns the exit code to use. */
export function runPwsh(args, { env = process.env, platform = process.platform } = {}) {
  const pwsh = env.SPARTANATLAS_PWSH || 'pwsh';
  // SPARTANATLAS_NODE lets the discovery script run this same Node for its -Full report.
  const r = spawnSync(pwsh, args, { stdio: 'inherit', env: { ...env, SPARTANATLAS_NODE: process.execPath } });
  if (r.error) {
    process.stderr.write(missingPwshMessage(pwsh, platform, r.error));
    return 127;
  }
  return r.status ?? 1;
}

// Run only when started directly, not when imported by the tests. Compare real paths:
// Node resolves symbolic links and, on Windows, the drive letter's case for the module URL.
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
if (process.argv[1] && real(resolve(process.argv[1])) === real(fileURLToPath(import.meta.url))) {
  process.exit(runPwsh(process.argv.slice(2)));
}
