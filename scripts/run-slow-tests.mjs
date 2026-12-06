#!/usr/bin/env node
// npm run test:slow: the tests that render whole samples with the real layout engine
// (minutes, not seconds). They are skipped by `npm test` and run by `npm run check`.

import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = ['visual-render.test.mjs', 'scale.test.mjs'].map((f) => join('test', f));
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, SPARTANATLAS_SLOW_TESTS: '1' } });
process.exit(r.error ? 1 : (r.status ?? 1));
