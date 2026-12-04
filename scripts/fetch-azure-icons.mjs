#!/usr/bin/env node
// Optional helper: download Microsoft's Azure architecture icon package to
// vendor/icons/azure/ for local use. Microsoft's terms apply to the icons; the
// package is never committed to this repository. See docs/icons.md.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../src/render/archify.mjs';
import { AZURE_ICON_PACKAGE as P } from '../src/providers/azure/types.mjs';

const dir = join(REPO_ROOT, 'vendor', 'icons', 'azure');
const file = join(dir, P.file);
const sha = (b) => createHash('sha256').update(b).digest('hex');

if (!process.argv.includes('--accept-microsoft-icon-terms')) {
  console.log(`Microsoft permits use of the Azure architecture icons in architectural diagrams,
training materials, or documentation, under its terms:
  ${P.terms}

Read the terms, then run again to download ${P.file}:
  npm run icons:azure -- --accept-microsoft-icon-terms

Or download it yourself and pass --azure-icons <zip or folder> to "spartanatlas render".`);
  process.exit(2);
}

if (existsSync(file) && sha(readFileSync(file)) === P.sha256) {
  console.log(`Already present: vendor/icons/azure/${P.file} (sha256 matches ${P.version}).`);
  process.exit(0);
}

const res = await fetch(P.url);
if (!res.ok) { console.error(`Download failed: HTTP ${res.status} from ${P.url}`); process.exit(1); }
const buf = Buffer.from(await res.arrayBuffer());
const got = sha(buf);
mkdirSync(dir, { recursive: true });
writeFileSync(file, buf);
if (got !== P.sha256) {
  console.warn(`Saved vendor/icons/azure/${P.file}, but its sha256 is ${got}, not the verified ${P.version} checksum.
Microsoft may have replaced the package. Review the icon mappings in src/providers/azure/types.mjs before release.`);
  process.exit(0);
}
console.log(`Saved vendor/icons/azure/${P.file} (${P.version}, sha256 verified).`);
