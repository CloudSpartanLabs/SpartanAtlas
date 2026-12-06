#!/usr/bin/env node
// Writes docs/azure-coverage.md from src/providers/azure/coverage.mjs.
// Run: node scripts/build-coverage-doc.mjs   (add --check to fail when the file is out of date)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageDocument } from '../src/providers/azure/coverage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'docs', 'azure-coverage.md');
const text = coverageDocument();

if (process.argv.includes('--check')) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (current !== text) { console.error('docs/azure-coverage.md is out of date. Run: node scripts/build-coverage-doc.mjs'); process.exit(1); }
  console.log('docs/azure-coverage.md is up to date.');
} else {
  writeFileSync(OUT, text);
  console.log(`Wrote docs/azure-coverage.md (${text.split('\n').length} lines).`);
}
