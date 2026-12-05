#!/usr/bin/env node
// One-time setup: fetch the pinned, official Archify release into vendor/archify
// and verify it. This is the only step that needs the network; rendering after
// setup is offline. Needs Git (git on Linux and macOS, git.exe on Windows).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, ARCHIFY_PIN } from '../src/render/archify.mjs';

const dest = join(REPO_ROOT, 'vendor', 'archify');
const GIT_HINT = {
  win32: 'Install it with: winget install --id Git.Git --source winget, then open a new terminal.',
  darwin: 'Install it with: xcode-select --install (or brew install git).',
};
const git = (args, opts = {}) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, ...opts }).trim();
  } catch (err) {
    if (err.code === 'ENOENT') {
      console.error(`Git was not found on PATH. npm run setup uses it to fetch Archify ${ARCHIFY_PIN.tag}.`);
      console.error(GIT_HINT[process.platform] ?? 'Install it with your package manager, for example: sudo apt install git');
      process.exit(1);
    }
    throw err;
  }
};

if (!existsSync(join(dest, '.git'))) {
  mkdirSync(join(REPO_ROOT, 'vendor'), { recursive: true });
  console.log(`Fetching Archify ${ARCHIFY_PIN.tag} from ${ARCHIFY_PIN.repo} ...`);
  // Keep Archify's files byte-for-byte as released: Git for Windows would otherwise
  // convert line endings to CRLF (core.autocrlf=true is its default).
  git(['clone', '--quiet', '--depth', '1', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '--branch', ARCHIFY_PIN.tag, ARCHIFY_PIN.repo, dest]);
}
const head = git(['-C', dest, 'rev-parse', 'HEAD']);
if (head !== ARCHIFY_PIN.commit) {
  console.error(`vendor/archify is at ${head}, expected ${ARCHIFY_PIN.commit} (${ARCHIFY_PIN.tag}).`);
  console.error('Delete vendor/archify and run "npm run setup" again.');
  process.exit(1);
}
// An older checkout made with core.autocrlf=true has CRLF files that differ from the release.
const converted = git(['-C', dest, 'ls-files', '--eol', '--', 'archify']).split(/\r?\n/).filter((l) => /\bi\/lf\s+w\/crlf\b/.test(l));
if (converted.length) {
  console.error(`vendor/archify has ${converted.length} file(s) with converted (CRLF) line endings, so it is not the release as published.`);
  console.error('Delete vendor/archify and run "npm run setup" again.');
  process.exit(1);
}
execFileSync(process.execPath, [join(dest, 'archify', 'bin', 'archify.mjs'), 'doctor'], {
  stdio: 'inherit',
  windowsHide: true,
  env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: '1' },
});
console.log(`\nArchify ${ARCHIFY_PIN.version} ready at vendor/archify (commit ${head.slice(0, 12)}).`);
console.log('Optional: official Azure icons, see docs/icons.md.');
console.log('Next: npm run demo');
