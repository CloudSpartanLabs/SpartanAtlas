#!/usr/bin/env node
// npm test: runs every test/*.test.mjs with Node's test runner. The files are
// listed here rather than with a shell glob, because cmd.exe on Windows does not
// expand globs and Node 20's test runner does not either.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join('test', f));
if (files.length === 0) {
  console.error('No test/*.test.mjs files found.');
  process.exit(1);
}
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { cwd: ROOT, stdio: 'inherit' });
process.exit(r.error ? 1 : (r.status ?? 1));
