// Runs PowerShell with the given arguments: SPARTANATLAS_PWSH if set, otherwise
// "pwsh" on PATH. Used by "npm run test:pwsh" and "npm run discover".
import { spawnSync } from 'node:child_process';

const pwsh = process.env.SPARTANATLAS_PWSH || 'pwsh';
const r = spawnSync(pwsh, process.argv.slice(2), { stdio: 'inherit' });
if (r.error) {
  process.stderr.write(`SpartanAtlas: could not start PowerShell as "${pwsh}". Install PowerShell 7.6 and put pwsh on PATH, or set SPARTANATLAS_PWSH to its full path. See docs/azure-discovery.md.\n`);
  process.exit(127);
}
process.exit(r.status ?? 1);
