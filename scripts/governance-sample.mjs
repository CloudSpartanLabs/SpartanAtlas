#!/usr/bin/env node
// npm run sample:governance
//   Runs the fictional governance sample end to end into out/samples/azure-governance/
//   (ignored by Git): diagrams, explorer, summary, network, governance and cost pages, every
//   report, every export, and the change report against the earlier baseline.
//   Add -- --html-only to skip the PDFs.

import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INV = 'examples/azure-governance/inventory.json';
const BASE = 'examples/azure-governance/baseline.json';
const OUT = join('out', 'samples', 'azure-governance');
const htmlOnly = process.argv.includes('--html-only') ? ['--html-only'] : [];

const steps = [
  ['render', INV, '--out', join(OUT, 'index.html')],
  ...['details', 'summary', 'governance', 'audit', 'network', 'cost'].map((t) => ['report', INV, '--type', t, '--out', join(OUT, 'reports', `${t}.pdf`), ...htmlOnly]),
  ['report', INV, '--type', 'cost', '--cost-tag', 'owner', '--out', join(OUT, 'reports', 'cost-by-owner.pdf'), ...htmlOnly],
  ['diff', BASE, INV, '--out', join(OUT, 'reports', 'change.pdf'), ...htmlOnly],
  ['export', INV, '--out', join(OUT, 'exports')],
];
let failed = false;
for (const args of steps) {
  const r = spawnSync(process.execPath, ['bin/spartanatlas.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write((r.stdout ?? '') + (r.stderr ?? ''));
  // Exit code 4 means the HTML was written but no browser was found to print the PDF.
  if (r.status !== 0 && r.status !== 4) failed = true;
}
process.stdout.write(failed ? '\nSome steps failed.\n' : `\nOpen ${join(OUT, 'index.html')} in a browser. Reports are in ${join(OUT, 'reports')}, exports in ${join(OUT, 'exports')}.\n`);
process.exit(failed ? 1 : 0);
