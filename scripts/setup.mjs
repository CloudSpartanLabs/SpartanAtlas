#!/usr/bin/env node
// One-time setup: fetch the pinned, official Archify release into vendor/archify
// and verify it. This is the only step that needs the network; rendering after
// setup is offline.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, ARCHIFY_PIN } from '../src/render/archify.mjs';

const dest = join(REPO_ROOT, 'vendor', 'archify');
const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();

if (!existsSync(join(dest, '.git'))) {
  mkdirSync(join(REPO_ROOT, 'vendor'), { recursive: true });
  console.log(`Fetching Archify ${ARCHIFY_PIN.tag} from ${ARCHIFY_PIN.repo} ...`);
  git(['clone', '--quiet', '--depth', '1', '--branch', ARCHIFY_PIN.tag, ARCHIFY_PIN.repo, dest]);
}
const head = git(['-C', dest, 'rev-parse', 'HEAD']);
if (head !== ARCHIFY_PIN.commit) {
  console.error(`vendor/archify is at ${head}, expected ${ARCHIFY_PIN.commit} (${ARCHIFY_PIN.tag}).`);
  console.error('Delete vendor/archify and run "npm run setup" again.');
  process.exit(1);
}
execFileSync(process.execPath, [join(dest, 'archify', 'bin', 'archify.mjs'), 'doctor'], {
  stdio: 'inherit',
  env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: '1' },
});
console.log(`\nArchify ${ARCHIFY_PIN.version} ready at vendor/archify (commit ${head.slice(0, 12)}).`);
console.log('Optional: official Azure icons, see docs/icons.md.');
console.log('Next: npm run demo');
